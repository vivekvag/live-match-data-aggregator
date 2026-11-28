import { afterAll, describe, expect, it } from "vitest";
import { createTestAggregator } from "./aggregator.ts";

let aggregator = createTestAggregator();
afterAll(() => aggregator.close());

type Snap = { sequence: number; revision?: number; runs: number; wickets: number; overs: string };

function delivery(deliveryId: string, s: Snap, extra: Record<string, unknown> = {}) {
  return {
    provider: "provider-a",
    deliveryId,
    occurredAt: `2026-10-22T14:00:${String(s.sequence % 60).padStart(2, "0")}.000Z`,
    providerMatchId: "a-match-1001",
    snapshot: { revision: 1, status: "live", innings: 1, ...s },
    ...extra,
  };
}

const post = (payload: unknown) =>
  aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: payload as object });

const score = async () => (await aggregator.http.inject({ method: "GET", url: "/matches/match-1001/score" })).json();

describe("push snapshots from Provider A", () => {
  it("applies snapshots delivered in order", async () => {
    const r1 = await post(delivery("d1", { sequence: 1, runs: 4, wickets: 0, overs: "0.4" }));
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({ snapshot: "applied", ball: "absent" });
    await post(delivery("d2", { sequence: 2, runs: 4, wickets: 1, overs: "0.5" }));

    expect(await score()).toEqual({
      status: "live",
      innings: 1,
      runs: 4,
      wickets: 1,
      overs: "0.5",
      servingProvider: "provider-a",
      occurredAt: "2026-10-22T14:00:02.000Z",
    });
  });

  it("answers a repeated delivery id with duplicate and changes nothing", async () => {
    const before = await score();
    const res = await post(delivery("d2", { sequence: 9, runs: 50, wickets: 5, overs: "9.9" }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ duplicate: true });
    expect(await score()).toEqual(before);
  });

  it("keeps the newer score when an older snapshot arrives late", async () => {
    await post(delivery("d4", { sequence: 4, runs: 10, wickets: 1, overs: "1.1" }));
    const res = await post(delivery("d3", { sequence: 3, runs: 8, wickets: 1, overs: "1.0" }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ snapshot: "stale", ball: "absent" });
    expect(await score()).toMatchObject({ runs: 10, wickets: 1, overs: "1.1" });
  });

  it("treats an equal (sequence, revision) as stale", async () => {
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
    const one = await aggregator.http.inject({ method: "GET", url: "/matches/match-1001" });
    expect(one.json()).toEqual({
      id: "match-1001",
      name: "India vs Australia",
      status: "live",
      score: { innings: 1, runs: 10, wickets: 2, overs: "1.1" },
      servingProvider: "provider-a",
      occurredAt: "2026-10-22T14:00:04.000Z",
    });
    const list = await aggregator.http.inject({ method: "GET", url: "/matches" });
    expect(list.json()).toEqual([
      { id: "match-1001", name: "India vs Australia", status: "live", score: { innings: 1, runs: 10, wickets: 2, overs: "1.1" } },
    ]);
  });

  it("rejects a malformed body with 400", async () => {
    const res = await post({ provider: "provider-a", deliveryId: "bad-1", snapshot: { sequence: "x" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
  });

  it("returns 404 for an unknown provider match id", async () => {
    const res = await post({ ...delivery("d-unknown", { sequence: 1, runs: 0, wickets: 0, overs: "0.0" }), providerMatchId: "nope" });
    expect(res.statusCode).toBe(404);
  });

  it("sends an ETag from the view version and answers 304 when it matches", async () => {
    let sequence = 100;
    for (const url of ["/matches", "/matches/match-1001", "/matches/match-1001/score"]) {
      const first = await aggregator.http.inject({ method: "GET", url });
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

  it("keeps the score across a restart against the same database", async () => {
    const before = await score();
    await aggregator.close();
    aggregator = createTestAggregator();
    expect(await score()).toEqual(before);
  });

  it("returns 503 when the database is unavailable", async () => {
    const down = createTestAggregator({ databaseUrl: "postgres://postgres:postgres@localhost:1/none" });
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
});
