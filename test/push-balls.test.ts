import { afterAll, describe, expect, it } from "vitest";
import { createTestAggregator } from "./aggregator.ts";

const aggregator = createTestAggregator();
afterAll(() => aggregator.close());

const occurredAt = "2026-10-22T14:00:00.000Z";

type Ball = { ballId: string; sequence: number; revision?: number; over: number; ball: number; text: string };
type Snap = { sequence: number; runs: number; wickets: number; overs: string };

function delivery(deliveryId: string, parts: { ball?: Ball; snap?: Snap }) {
  return {
    provider: "provider-a",
    deliveryId,
    occurredAt,
    providerMatchId: "a-match-1001",
    ...(parts.snap && { snapshot: { revision: 1, status: "live", innings: 1, ...parts.snap } }),
    ...(parts.ball && { commentary: { revision: 1, innings: 1, ...parts.ball } }),
  };
}

const post = (payload: unknown) =>
  aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: payload as object });

const get = (url: string) => aggregator.http.inject({ method: "GET", url });
const commentary = async () => (await get("/matches/match-1001/commentary")).json();
const texts = async () => (await commentary()).map((e: { text: string }) => e.text);

describe("push balls from Provider A", () => {
  it("returns an empty commentary before any ball", async () => {
    const res = await get("/matches/match-1001/commentary");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it("returns 404 for the commentary of an unknown match", async () => {
    expect((await get("/matches/nope/commentary")).statusCode).toBe(404);
  });

  it("accepts a delivery with only a ball and serves it as a commentary entry", async () => {
    const res = await post(delivery("b1", { ball: { ballId: "1-0-1", sequence: 1, over: 0, ball: 1, text: "Dot ball." } }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ snapshot: "absent", ball: "applied" });
    expect(await commentary()).toEqual([
      { ballId: "1-0-1", sequence: 1, revision: 1, innings: 1, over: 0, ball: 1, text: "Dot ball.", occurredAt },
    ]);
  });

  it("replaces the text on a commentary correction and keeps one entry", async () => {
    await post(delivery("b2", { ball: { ballId: "1-0-2", sequence: 2, over: 0, ball: 2, text: "Dropped!" } }));
    const res = await post(
      delivery("b2-fix", { ball: { ballId: "1-0-2", sequence: 2, revision: 2, over: 0, ball: 2, text: "Caught at slip." } }),
    );
    expect(res.json()).toEqual({ snapshot: "absent", ball: "applied" });
    expect(await texts()).toEqual(["Dot ball.", "Caught at slip."]);
    expect((await commentary())[1]).toMatchObject({ ballId: "1-0-2", revision: 2 });
  });

  it("reports an equal or lower ball revision as stale and keeps the text", async () => {
    const res = await post(delivery("b2-old", { ball: { ballId: "1-0-2", sequence: 2, over: 0, ball: 2, text: "Dropped!" } }));
    expect(res.json()).toEqual({ snapshot: "absent", ball: "stale" });
    expect(await texts()).toEqual(["Dot ball.", "Caught at slip."]);
  });

  it("keeps the newer score while an older snapshot's late ball slots in by sequence", async () => {
    await post(
      delivery("b4", {
        snap: { sequence: 4, runs: 6, wickets: 1, overs: "0.4" },
        ball: { ballId: "1-0-4", sequence: 4, over: 0, ball: 4, text: "Four." },
      }),
    );
    const late = await post(
      delivery("b3", {
        snap: { sequence: 3, runs: 2, wickets: 1, overs: "0.3" },
        ball: { ballId: "1-0-3", sequence: 3, over: 0, ball: 3, text: "Two runs." },
      }),
    );
    expect(late.json()).toEqual({ snapshot: "stale", ball: "applied" });
    expect((await get("/matches/match-1001/score")).json()).toMatchObject({ runs: 6, wickets: 1, overs: "0.4" });
    expect(await texts()).toEqual(["Dot ball.", "Caught at slip.", "Two runs.", "Four."]);
  });

  it("keeps every ball when deliveries for the same match arrive concurrently", async () => {
    // 20 parallel deliveries: without the per-match lock (ADR 0004) the view rebuilds race and drop balls.
    const balls = Array.from({ length: 20 }, (_, i) => ({ ballId: `c-${i}`, sequence: 100 + i, over: 2, ball: i, text: `Concurrent ${i}.` }));
    const replies = await Promise.all(balls.map((b) => post(delivery(b.ballId, { ball: b }))));
    expect(replies.map((r) => r.json())).toEqual(balls.map(() => ({ snapshot: "absent", ball: "applied" })));
    expect((await texts()).slice(-20)).toEqual(balls.map((b) => b.text));
  });

  it("sends an ETag on the commentary and answers 304 until a ball changes it", async () => {
    const url = "/matches/match-1001/commentary";
    const etag = (await get(url)).headers.etag as string;
    expect(etag).toBeTruthy();
    const same = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": etag } });
    expect(same.statusCode).toBe(304);
    await post(delivery("e1", { ball: { ballId: "1-1-1", sequence: 200, over: 3, ball: 1, text: "Wide." } }));
    const changed = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": etag } });
    expect(changed.statusCode).toBe(200);
  });
});
