import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadScenario } from "../src/mock-provider-a/scenarios.ts";
import { createTestAggregator, replayScenario, resetDb } from "./aggregator.ts";

const aggregator = createTestAggregator();
afterAll(() => aggregator.close());

const occurredAt = "2026-10-22T14:00:00.000Z";

type Ball = { ballId: string; sequence: number; revision?: number; over: number; ball: number; text: string };

function delivery(deliveryId: string, ball: Ball) {
  return {
    provider: "provider-a",
    deliveryId,
    occurredAt,
    providerMatchId: "a-match-1001",
    commentary: { revision: 1, innings: 1, ...ball },
  };
}

const post = (payload: unknown) =>
  aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: payload as object });

const get = (url: string) => aggregator.http.inject({ method: "GET", url });
const commentary = async () => (await get("/matches/match-1001/commentary")).json();
const texts = async () => (await commentary()).map((b: { text: string }) => b.text);

describe("push balls from Provider A", () => {
  it("returns an empty commentary before any ball", async () => {
    const res = await get("/matches/match-1001/commentary");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("returns 404 for the commentary of an unknown match", async () => {
    expect((await get("/matches/nope/commentary")).statusCode).toBe(404);
  });

  it("accepts a delivery with only a ball and serves it in the commentary", async () => {
    const res = await post(delivery("b1", { ballId: "1-0-1", sequence: 1, over: 0, ball: 1, text: "Dot ball." }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ snapshot: "absent", ball: "applied" });
    expect(await commentary()).toEqual([
      { ballId: "1-0-1", sequence: 1, revision: 1, innings: 1, over: 0, ball: 1, text: "Dot ball.", occurredAt },
    ]);
  });

  it("keeps every ball when deliveries for the same match arrive concurrently", async () => {
    // 20 parallel deliveries: without the per-match lock (ADR 0004) the view rebuilds race and drop balls.
    const balls = Array.from({ length: 20 }, (_, i) => ({
      ballId: `c-${i}`,
      sequence: 100 + i,
      over: 2,
      ball: i,
      text: `Concurrent ${i}.`,
    }));
    const replies = await Promise.all(balls.map((b) => post(delivery(b.ballId, b))));
    expect(replies.map((r) => r.json())).toEqual(balls.map(() => ({ snapshot: "absent", ball: "applied" })));
    expect((await texts()).slice(-20)).toEqual(balls.map((b) => b.text));
  });

  it("sends an ETag on the commentary and answers 304 until a ball changes it", async () => {
    const url = "/matches/match-1001/commentary";
    const etag = (await get(url)).headers.etag as string;
    expect(etag).toBeTruthy();
    const same = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": etag } });
    expect(same.statusCode).toBe(304);
    await post(delivery("e1", { ballId: "1-1-1", sequence: 200, over: 3, ball: 1, text: "Wide." }));
    const changed = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": etag } });
    expect(changed.statusCode).toBe(200);
  });
});

describe("Provider A ball scenarios", () => {
  beforeEach(resetDb);

  it("out-of-order: a late ball slots in by sequence", async () => {
    expect(await replayScenario(aggregator, "out-of-order")).toEqual([
      { snapshot: "absent", ball: "applied" },
      { snapshot: "absent", ball: "applied" },
      { snapshot: "absent", ball: "applied" },
    ]);
    expect((await commentary()).map((b: { ballId: string }) => b.ballId)).toEqual([
      "inn1-12.3",
      "inn1-12.4",
      "inn1-12.5",
    ]);
  });

  it("correction: replaces the text and keeps one ball; an older revision is stale", async () => {
    expect(await replayScenario(aggregator, "correction")).toEqual([
      { snapshot: "applied", ball: "applied" },
      { snapshot: "absent", ball: "applied" },
    ]);
    const corrected = ["Caught! Full and straight, edged and taken at slip."];
    expect(await texts()).toEqual(corrected);
    expect((await commentary())[0]).toMatchObject({ ballId: "inn1-12.4", revision: 2 });

    // The original revision again, under a new delivery id.
    const [original] = loadScenario("correction");
    const res = await post({ ...original.body, deliveryId: "cor-1-again" });
    expect(res.json()).toEqual({ snapshot: "stale", ball: "stale" });
    expect(await texts()).toEqual(corrected);
  });
});
