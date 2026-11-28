import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeProviderB } from "../src/mock-provider-b/fake-provider-b.ts";
import { createTestAggregator } from "./aggregator.ts";

let fake: Awaited<ReturnType<typeof startFakeProviderB>>;
let aggregator: ReturnType<typeof createTestAggregator>;

beforeAll(async () => {
  fake = await startFakeProviderB();
  aggregator = createTestAggregator({ providerBUrl: fake.url, primaryProvider: "provider-b" });
});
afterAll(async () => {
  await aggregator.close();
  await fake.stop();
});
beforeEach(async () => {
  await fetch(`${fake.url}/control/reset`, { method: "POST" });
});

const advance = (times = 1) =>
  Array.from({ length: times }).reduce<Promise<unknown>>(
    (p) => p.then(() => fetch(`${fake.url}/control/advance`, { method: "POST" })),
    Promise.resolve(),
  );
const get = (url: string) => aggregator.http.inject({ method: "GET", url });
const score = async () => (await get("/matches/match-1001/score")).json();
const commentary = async () => (await get("/matches/match-1001/commentary")).json();
const etag = async () => (await get("/matches/match-1001")).headers.etag;

describe("poll Provider B (B is primary)", () => {
  it("serves B's score and commentary after a poll", async () => {
    await aggregator.pollOnce();
    expect(await score()).toEqual({
      status: "live",
      innings: 1,
      runs: 94,
      wickets: 2,
      overs: "12.3",
      servingProvider: "provider-b",
      occurredAt: "2026-10-22T14:02:40.000Z",
    });
    expect((await commentary()).map((b: { ballId: string }) => b.ballId)).toEqual(["inn1-12.3"]);
  });

  it("repeated identical polls change nothing", async () => {
    await aggregator.pollOnce();
    const before = { score: await score(), commentary: await commentary(), etag: await etag() };
    await advance(); // frame 1: identical body
    await aggregator.pollOnce();
    await aggregator.pollOnce();
    expect({ score: await score(), commentary: await commentary(), etag: await etag() }).toEqual(before);
  });

  it("applies a newer score, then a new ball", async () => {
    await advance(2);
    await aggregator.pollOnce();
    expect(await score()).toMatchObject({ runs: 98, overs: "12.4" });
    await advance();
    await aggregator.pollOnce();
    expect((await commentary()).map((b: { ballId: string }) => b.ballId)).toEqual(["inn1-12.3", "inn1-12.4"]);
  });

  it("ignores a stale snapshot even with a fresher asOf", async () => {
    await advance(3);
    await aggregator.pollOnce();
    const before = await score();
    await advance(); // frame 4: #14 with asOf 14:03:40
    await aggregator.pollOnce();
    expect(await score()).toEqual(before);
    expect(before).toMatchObject({ runs: 98, occurredAt: "2026-10-22T14:03:11.000Z" });
  });

  it("a 503 keeps the last good state and backs off 2, 4, 8 ... capped at 30 seconds", async () => {
    await advance(4);
    await aggregator.pollOnce();
    const before = { score: await score(), commentary: await commentary() };
    expect(aggregator.nextPollDelayMs()).toBe(2000);

    await advance(); // frame 5: 503
    const delays = [];
    for (let i = 0; i < 6; i++) {
      await aggregator.pollOnce();
      delays.push(aggregator.nextPollDelayMs());
    }
    expect(delays).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
    expect({ score: await score(), commentary: await commentary() }).toEqual(before);
  });

  it("recovers after an error and restores the normal interval", async () => {
    await aggregator.pollOnce(); // a success clears backoff left by the previous test
    await advance(5);
    await aggregator.pollOnce();
    await aggregator.pollOnce();
    expect(aggregator.nextPollDelayMs()).toBe(4000);
    await advance(); // frame 6: recovered
    await aggregator.pollOnce();
    expect(aggregator.nextPollDelayMs()).toBe(2000);
    expect(await score()).toMatchObject({ runs: 104, overs: "12.6", occurredAt: "2026-10-22T14:04:05.000Z" });
  });

  it("treats a body that fails the schema as an error", async () => {
    const bad = await startFakeBadBody();
    const agg = createTestAggregator({ providerBUrl: bad.url, primaryProvider: "provider-b" });
    try {
      await agg.pollOnce();
      expect(agg.nextPollDelayMs()).toBe(2000); // first failure: 2 s backoff
      await agg.pollOnce();
      expect(agg.nextPollDelayMs()).toBe(4000);
    } finally {
      await agg.close();
      await bad.close();
    }
  });
});

async function startFakeBadBody() {
  const { default: Fastify } = await import("fastify");
  const app = Fastify();
  app.get("/provider/matches/:id/*", async () => ({ provider: "provider-b", snapshot: { runs: "lots" } }));
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  return { url, close: () => app.close() };
}
