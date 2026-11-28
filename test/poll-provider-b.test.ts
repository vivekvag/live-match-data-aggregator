import type { FastifyReply } from "fastify";
import pg from "pg";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nextPollDelayMs } from "../src/aggregator/poll-provider-b.ts";
import { startFakeProviderB } from "../src/mock-provider-b/fake-provider-b.ts";
import { frames } from "../src/mock-provider-b/frames.ts";
import { createTestAggregator, downDatabaseUrl, latestInboundRecords, resetDb, testDatabaseUrl } from "./aggregator.ts";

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
const ballIds = async () => (await commentary()).map((b: { ballId: string }) => b.ballId);
const etag = async () => (await get("/matches/match-1001")).headers.etag;

describe("poll Provider B (B is primary)", () => {
  it("serves B's score and commentary after a poll", async () => {
    expect(await aggregator.pollOnce()).toBe(0);
    expect(await score()).toEqual({
      status: "live",
      innings: 1,
      runs: 94,
      wickets: 2,
      overs: "12.3",
      primaryProvider: "provider-b",
      occurredAt: "2026-10-22T14:02:40.000Z",
    });
    expect(await ballIds()).toEqual(["inn1-12.3"]);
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
    expect(await ballIds()).toEqual(["inn1-12.3", "inn1-12.4"]);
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

  it("a 503 keeps the last good state, counts each tick as a failure and stores both errors", async () => {
    await advance(4);
    expect(await aggregator.pollOnce()).toBe(0);
    const before = { score: await score(), commentary: await commentary() };

    await advance(); // frame 5: 503
    const failures = [];
    for (let i = 0; i < 3; i++) failures.push(await aggregator.pollOnce());
    expect(failures).toEqual([1, 2, 3]);
    expect({ score: await score(), commentary: await commentary() }).toEqual(before);
    expect(await latestInboundRecords(2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "poll-score",
          outcome: "error",
          body: expect.objectContaining({ status: 503 }),
        }),
        expect.objectContaining({
          kind: "poll-commentary",
          outcome: "error",
          body: expect.objectContaining({ status: 503 }),
        }),
      ]),
    );
  });

  it("recovers after an error and resets the failure count", async () => {
    await aggregator.pollOnce(); // a success clears failures left by the previous test
    await advance(5);
    await aggregator.pollOnce();
    expect(await aggregator.pollOnce()).toBe(2);
    await advance(); // frame 6: recovered
    expect(await aggregator.pollOnce()).toBe(0);
    expect(await score()).toMatchObject({ runs: 104, overs: "12.6", occurredAt: "2026-10-22T14:04:05.000Z" });
  });
});

describe("poll backoff", () => {
  it("waits the interval after a success, then 2, 4, 8 ... capped at 30 seconds", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((failures) => nextPollDelayMs(failures, 2000))).toEqual([
      2000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(nextPollDelayMs(0, 5000)).toBe(5000);
  });
});

describe("poll Provider B failures", () => {
  const first = frames[0] as { snapshot: object; items: object[] };
  const scoreBody = { provider: "provider-b", providerMatchId: "b-match-1001", snapshot: first.snapshot };
  const commentaryBody = { provider: "provider-b", providerMatchId: "b-match-1001", items: first.items };

  // Each test starts from an empty B state, so a poll that stores nothing leaves the view empty.
  beforeEach(resetDb);

  it("applies a good score when commentary fails, and good commentary when the score fails", async () => {
    const half = await startFakeB({ score: () => scoreBody, commentary: unavailable });
    const agg = createTestAggregator({ providerBUrl: half.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      const read = async (url: string) => (await agg.http.inject({ method: "GET", url })).json();
      expect(await read("/matches/match-1001/score")).toMatchObject({ runs: 94, wickets: 2 });
      expect(await read("/matches/match-1001/commentary")).toEqual([]);

      half.set({ score: unavailable, commentary: () => commentaryBody });
      expect(await agg.pollOnce()).toBe(2);
      expect((await read("/matches/match-1001/commentary")).map((b: { ballId: string }) => b.ballId)).toEqual([
        "inn1-12.3",
      ]);
    } finally {
      await agg.close();
      await half.close();
    }
  });

  it("treats a body that fails the schema as a failure", async () => {
    const bad = await startFakeB({ score: badBody, commentary: badBody });
    const agg = createTestAggregator({ providerBUrl: bad.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      expect(await agg.pollOnce()).toBe(2);
      expect((await latestInboundRecords(2)).map((r) => r.outcome)).toEqual(["rejected", "rejected"]);
    } finally {
      await agg.close();
      await bad.close();
    }
  });

  it("treats a non-JSON body as a failure and stores it as error", async () => {
    const html = await startFakeB({ score: notJson, commentary: notJson });
    const agg = createTestAggregator({ providerBUrl: html.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      const records = await latestInboundRecords(2);
      expect(records.map((r) => r.outcome)).toEqual(["error", "error"]);
      expect(records[0].body).toMatchObject({ status: 200, error: "non-json" });
    } finally {
      await agg.close();
      await html.close();
    }
  });

  it("treats a request slower than 1500 ms as a failure and stores it as error", async () => {
    const slow = await startFakeB({ score: () => scoreBody, commentary: () => commentaryBody, delayMs: 2500 });
    const agg = createTestAggregator({ providerBUrl: slow.url, primaryProvider: "provider-b" });
    try {
      const started = Date.now();
      expect(await agg.pollOnce()).toBe(1);
      expect(Date.now() - started).toBeLessThan(2500);
      const records = await latestInboundRecords(2);
      expect(records.map((r) => [r.outcome, r.body.error])).toEqual([
        ["error", "timeout"],
        ["error", "timeout"],
      ]);
      const read = async (url: string) => (await agg.http.inject({ method: "GET", url })).json();
      expect(await read("/matches/match-1001/score")).toMatchObject({ runs: null });
    } finally {
      await agg.close();
      await slow.close();
    }
  }, 10_000);

  it("rejects NUL or lone surrogates in B's JSON and stores NUL in non-JSON text as error", async () => {
    const nul = { ...scoreBody, extra: "a\u0000b" };
    const html = (reply: FastifyReply) => reply.type("text/html").send("<html>\u0000</html>");
    const odd = await startFakeB({ score: () => nul, commentary: html });
    const agg = createTestAggregator({ providerBUrl: odd.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      const records = await latestInboundRecords(2);
      expect(records.map((r) => [r.kind, r.outcome]).sort()).toEqual([
        ["poll-commentary", "error"],
        ["poll-score", "rejected"],
      ]);
    } finally {
      await agg.close();
      await odd.close();
    }
  });

  it("rejects a body for another provider match id and does not apply it", async () => {
    const other = { ...scoreBody, providerMatchId: "b-match-9999" };
    const wrong = await startFakeB({ score: () => other, commentary: () => commentaryBody });
    const agg = createTestAggregator({ providerBUrl: wrong.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      const read = async (url: string) => (await agg.http.inject({ method: "GET", url })).json();
      expect(await read("/matches/match-1001/score")).toMatchObject({ runs: null });
      const records = await latestInboundRecords(2);
      expect(records.find((r) => r.kind === "poll-score")).toMatchObject({ outcome: "rejected" });
    } finally {
      await agg.close();
      await wrong.close();
    }
  });

  it("stores a response over 1 MB as error, with or without a content-length", async () => {
    const big = { ...commentaryBody, pad: "x".repeat(1024 * 1024) };
    const chunked = (reply: FastifyReply) => reply.type("application/json").send(Readable.from([JSON.stringify(big)]));
    const huge = await startFakeB({ score: () => big, commentary: chunked });
    const agg = createTestAggregator({ providerBUrl: huge.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      const records = await latestInboundRecords(2);
      expect(records.map((r) => [r.outcome, r.body.error])).toEqual([
        ["error", "too-large"],
        ["error", "too-large"],
      ]);
    } finally {
      await agg.close();
      await huge.close();
    }
  });

  it("keeps applying commentary when storing B's score throws", async () => {
    const client = new pg.Client({ connectionString: testDatabaseUrl });
    await client.connect();
    await client.query(`
      CREATE FUNCTION fail_b_snapshot() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN IF NEW.provider = 'provider-b' THEN RAISE EXCEPTION 'test: snapshot write fails'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_b_snapshot BEFORE INSERT ON snapshot FOR EACH ROW EXECUTE FUNCTION fail_b_snapshot();`);
    const half = await startFakeB({ score: () => scoreBody, commentary: () => commentaryBody });
    const agg = createTestAggregator({ providerBUrl: half.url, primaryProvider: "provider-b" });
    try {
      expect(await agg.pollOnce()).toBe(1);
      const read = async (url: string) => (await agg.http.inject({ method: "GET", url })).json();
      expect((await read("/matches/match-1001/commentary")).map((b: { ballId: string }) => b.ballId)).toEqual([
        "inn1-12.3",
      ]);
    } finally {
      await client.query("DROP TRIGGER fail_b_snapshot ON snapshot; DROP FUNCTION fail_b_snapshot();");
      await client.end();
      await agg.close();
      await half.close();
    }
  });

  it("counts a tick as a failure when the database is down", async () => {
    const down = createTestAggregator({ databaseUrl: downDatabaseUrl, providerBUrl: fake.url });
    try {
      expect(await down.pollOnce()).toBe(1);
      expect(await down.pollOnce()).toBe(2);
    } finally {
      await down.close();
    }
  });
});

type Handler = (reply: FastifyReply) => unknown;
const unavailable = Symbol("503");
const notJsonBody = Symbol("non-json");
const badBody = () => ({ provider: "provider-b", snapshot: { runs: "lots" } });
const notJson = () => notJsonBody;

/** A Provider B whose score and commentary answers a test sets, optionally after a delay. */
async function startFakeB(initial: { score: Handler | symbol; commentary: Handler | symbol; delayMs?: number }) {
  const { default: Fastify } = await import("fastify");
  let parts = initial;
  const app = Fastify({ forceCloseConnections: true });
  app.get<{ Params: { part: "score" | "commentary" } }>("/provider/matches/:id/:part", async (req, reply) => {
    if (parts.delayMs) await new Promise((resolve) => setTimeout(resolve, parts.delayMs));
    const answer = parts[req.params.part];
    if (answer === unavailable) return reply.code(503).send({ error: "provider unavailable" });
    const body = typeof answer === "function" ? answer(reply) : answer;
    if (body === notJsonBody) return reply.type("text/html").send("<html>maintenance</html>");
    return body;
  });
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    url,
    set: (next: Partial<typeof initial>) => (parts = { ...parts, ...next }),
    close: () => app.close(),
  };
}
