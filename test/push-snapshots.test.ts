import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  createTestAggregator,
  downDatabaseUrl,
  latestInboundRecords,
  replayScenario,
  resetDb,
  testDatabaseUrl,
} from "./aggregator.ts";

let aggregator = createTestAggregator();
afterAll(() => aggregator.close());

type Snap = { sequence: number; revision?: number; runs: number; wickets: number; overs: string };

function delivery(deliveryId: string, snap: Snap, extra: Record<string, unknown> = {}) {
  return {
    provider: "provider-a",
    deliveryId,
    occurredAt: `2026-10-22T14:00:${String(snap.sequence % 60).padStart(2, "0")}.000Z`,
    providerMatchId: "a-match-1001",
    snapshot: { revision: 1, status: "live", innings: 1, ...snap },
    ...extra,
  };
}

const post = (payload: unknown) =>
  aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: payload as object });

const postText = (payload: string) =>
  aggregator.http.inject({
    method: "POST",
    url: "/webhooks/provider-a",
    headers: { "content-type": "application/json" },
    payload,
  });

const get = (url: string) => aggregator.http.inject({ method: "GET", url });
const score = async () => (await get("/matches/match-1001/score")).json();
const commentary = async () => (await get("/matches/match-1001/commentary")).json();

describe("push snapshots from Provider A", () => {
  it("treats an equal (sequence, revision) as stale", async () => {
    await post(delivery("d4", { sequence: 4, runs: 10, wickets: 1, overs: "1.1" }));
    const res = await post(delivery("d5", { sequence: 4, runs: 99, wickets: 9, overs: "9.9" }));
    expect(res.json()).toEqual({ snapshot: "stale", ball: "absent" });
    expect(await score()).toMatchObject({ runs: 10, wickets: 1 });
  });

  it("applies a same-sequence, higher-revision snapshot as a score correction", async () => {
    const res = await post(delivery("d6", { sequence: 4, revision: 2, runs: 10, wickets: 2, overs: "1.1" }));
    expect(res.json()).toEqual({ snapshot: "applied", ball: "absent" });
    expect(await score()).toMatchObject({ runs: 10, wickets: 2, overs: "1.1" });
  });

  it("shows the score on the match and the match list", async () => {
    expect((await get("/matches/match-1001")).json()).toEqual({
      id: "match-1001",
      name: "India vs Australia",
      status: "live",
      score: { innings: 1, runs: 10, wickets: 2, overs: "1.1" },
      primaryProvider: "provider-a",
      occurredAt: "2026-10-22T14:00:04.000Z",
    });
    expect((await get("/matches")).json()).toEqual([
      {
        id: "match-1001",
        name: "India vs Australia",
        status: "live",
        score: { innings: 1, runs: 10, wickets: 2, overs: "1.1" },
      },
    ]);
  });

  it("rejects a malformed body with 400", async () => {
    const res = await post({ provider: "provider-a", deliveryId: "bad-1", snapshot: { sequence: "x" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
  });

  it("rejects a body that is not JSON with 400 and stores it as rejected", async () => {
    const res = await aggregator.http.inject({
      method: "POST",
      url: "/webhooks/provider-a",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
    expect(await latestInboundRecords(1)).toEqual([
      { provider: "provider-a", kind: "delivery", body: "{not json", outcome: "rejected" },
    ]);
  });

  it("rejects commentary text over 2000 characters with 400", async () => {
    const ball = { ballId: "long", sequence: 5, revision: 1, innings: 1, over: 1, ball: 2, text: "x".repeat(2001) };
    const res = await post(
      delivery("long-1", { sequence: 5, runs: 10, wickets: 2, overs: "1.2" }, { commentary: ball }),
    );
    expect(res.statusCode).toBe(400);
  });

  it("rejects a body over 64 KB with 413 and stores a marker as rejected", async () => {
    const res = await post(
      delivery("huge-1", { sequence: 5, runs: 10, wickets: 2, overs: "1.2" }, { pad: "x".repeat(70_000) }),
    );
    expect(res.statusCode).toBe(413);
    const [record] = await latestInboundRecords(1);
    expect(record).toMatchObject({ outcome: "rejected", body: { error: "body too large" } });
    expect(JSON.stringify(record.body).length).toBeLessThan(1000);
  });

  it("stores a body with any or no content type as rejected when it is not a delivery", async () => {
    for (const headers of [{ "content-type": "text/plain" }, { "content-type": "application/xml" }, {}]) {
      const res = await aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", headers, payload: "hi" });
      expect(res.statusCode, JSON.stringify(headers)).toBe(400);
      expect(await latestInboundRecords(1)).toEqual([
        { provider: "provider-a", kind: "delivery", body: "hi", outcome: "rejected" },
      ]);
    }
  });

  it("returns 404 for an unknown provider match id", async () => {
    const res = await post({
      ...delivery("d-unknown", { sequence: 1, runs: 0, wickets: 0, overs: "0.0" }),
      providerMatchId: "nope",
    });
    expect(res.statusCode).toBe(404);
  });

  it("sends an ETag from the view version and answers 304 when it matches", async () => {
    let sequence = 100;
    for (const url of ["/matches", "/matches/match-1001", "/matches/match-1001/score"]) {
      const first = await get(url);
      const etag = first.headers.etag as string;
      expect(etag).toBeTruthy();
      const again = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": etag } });
      expect(again.statusCode).toBe(304);
      expect(again.body).toBe("");

      const p = await post(delivery(`etag-${url}`, { sequence: sequence++, runs: 20, wickets: 2, overs: "2.1" }));
      expect(p.json()).toMatchObject({ snapshot: "applied" });
      const changed = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": etag } });
      expect(changed.statusCode).toBe(200);
      expect(changed.headers.etag).not.toBe(etag);
    }
  });

  it("answers 304 for a weak tag, a tag in a list, and *", async () => {
    const url = "/matches/match-1001/score";
    const etag = (await get(url)).headers.etag as string;
    for (const ifNoneMatch of [`W/${etag}`, `"v0", ${etag}`, "*"]) {
      const res = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": ifNoneMatch } });
      expect(res.statusCode, ifNoneMatch).toBe(304);
    }
    const other = await aggregator.http.inject({ method: "GET", url, headers: { "if-none-match": `"v0", W/"other"` } });
    expect(other.statusCode).toBe(200);
  });

  it("keeps the score and commentary across a restart against the same database", async () => {
    const ball = { ballId: "r-1", sequence: 300, revision: 1, innings: 1, over: 3, ball: 1, text: "Before restart." };
    await post(delivery("r-1", { sequence: 300, runs: 30, wickets: 3, overs: "3.1" }, { commentary: ball }));
    const before = { score: await score(), commentary: await commentary() };
    expect(before.commentary.map((b: { ballId: string }) => b.ballId)).toEqual(["r-1"]);
    await aggregator.close();
    aggregator = createTestAggregator();
    expect({ score: await score(), commentary: await commentary() }).toEqual(before);
  });

  it("returns 503 when the database is unavailable", async () => {
    const down = createTestAggregator({ databaseUrl: downDatabaseUrl });
    try {
      const res = await down.http.inject({
        method: "POST",
        url: "/webhooks/provider-a",
        payload: delivery("d-down", { sequence: 1, runs: 0, wickets: 0, overs: "0.0" }),
      });
      expect(res.statusCode).toBe(503);
    } finally {
      await down.close();
    }
  });

  it("returns 500, not 503, when storing fails for another reason", async () => {
    // A database that does not exist is a setup error: retrying will not help.
    const missing = createTestAggregator({ databaseUrl: `${new URL("/no_such_db", testDatabaseUrl)}` });
    try {
      const res = await missing.http.inject({
        method: "POST",
        url: "/webhooks/provider-a",
        payload: delivery("d-missing", { sequence: 1, runs: 0, wickets: 0, overs: "0.0" }),
      });
      expect(res.statusCode).toBe(500);
    } finally {
      await missing.close();
    }
  });

  it("rejects numbers above the integer column range with 400 and stores them as rejected", async () => {
    for (const field of ["sequence", "revision", "runs", "wickets"]) {
      const snap = { sequence: 400, runs: 0, wickets: 0, overs: "0.0", [field]: 3_000_000_000 };
      const res = await post(delivery(`d-huge-${field}`, snap));
      expect(res.statusCode, field).toBe(400);
      expect(await latestInboundRecords(1), field).toMatchObject([{ outcome: "rejected" }]);
    }
  });

  it("rejects a JSON null body with 400 and stores it as rejected", async () => {
    const res = await postText("null");
    expect(res.statusCode).toBe(400);
    expect(await latestInboundRecords(1)).toEqual([
      { provider: "provider-a", kind: "delivery", body: { body: null }, outcome: "rejected" },
    ]);
  });

  it("rejects NUL and lone surrogates with 400 and stores a cleaned body as rejected", async () => {
    const valid = delivery("d-nul", { sequence: 401, runs: 0, wickets: 0, overs: "0.0" });
    const bodies = [
      JSON.stringify({ ...valid, extra: "a\u0000b" }),
      JSON.stringify(valid).replace('"d-nul"', '"d-\\u0000"'),
      JSON.stringify({ ...valid, extra: "x" }).replace('"x"', '"\\ud800"'),
      "not json \u0000 at all",
    ];
    for (const body of bodies) {
      const res = await postText(body);
      expect(res.statusCode, body).toBe(400);
      expect(await latestInboundRecords(1), body).toMatchObject([{ outcome: "rejected" }]);
    }
  });
});

describe("Provider A scenarios", () => {
  beforeEach(resetDb);

  it("ordered: applies each delivery in turn", async () => {
    expect(await replayScenario(aggregator, "ordered")).toEqual([
      { snapshot: "applied", ball: "applied" },
      { snapshot: "applied", ball: "applied" },
      { snapshot: "applied", ball: "applied" },
    ]);
    expect(await score()).toEqual({
      status: "live",
      innings: 1,
      runs: 99,
      wickets: 2,
      overs: "12.5",
      primaryProvider: "provider-a",
      occurredAt: "2026-10-22T14:03:35.000Z",
    });
    expect((await commentary()).map((b: { ballId: string }) => b.ballId)).toEqual([
      "inn1-12.3",
      "inn1-12.4",
      "inn1-12.5",
    ]);
  });

  it("duplicate: answers a repeated delivery id with duplicate and changes nothing", async () => {
    const [first, repeat] = await replayScenario(aggregator, "duplicate");
    expect(first).toEqual({ snapshot: "applied", ball: "applied" });
    expect(repeat).toEqual({ duplicate: true });
    expect(await score()).toMatchObject({ runs: 94, wickets: 2, overs: "12.3" });
    expect(await commentary()).toHaveLength(1);
  });

  it("delayed-old-snapshot: keeps the newer score when an older snapshot arrives late", async () => {
    expect(await replayScenario(aggregator, "delayed-old-snapshot")).toEqual([
      { snapshot: "applied", ball: "absent" },
      { snapshot: "applied", ball: "absent" },
      { snapshot: "stale", ball: "absent" },
    ]);
    expect(await score()).toMatchObject({ runs: 99, wickets: 2, overs: "12.5" });
  });
});
