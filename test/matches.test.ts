import { afterAll, describe, expect, it } from "vitest";
import { createTestAggregator } from "./aggregator.ts";

const aggregator = createTestAggregator();
afterAll(() => aggregator.close());

describe("walking skeleton", () => {
  it("health returns 200", async () => {
    const res = await aggregator.http.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
  });

  it("lists match-1001 with no score yet", async () => {
    const res = await aggregator.http.inject({ method: "GET", url: "/matches" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      { id: "match-1001", name: "India vs Australia", status: null, score: null },
    ]);
  });

  it("opens one match by id, served from Provider A by default", async () => {
    const res = await aggregator.http.inject({ method: "GET", url: "/matches/match-1001" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      id: "match-1001",
      name: "India vs Australia",
      status: null,
      score: null,
      primaryProvider: "provider-a",
      occurredAt: null,
    });
  });

  it("reports the configured primary provider", async () => {
    const b = createTestAggregator({ primaryProvider: "provider-b" });
    try {
      const res = await b.http.inject({ method: "GET", url: "/matches/match-1001" });
      expect(res.json().primaryProvider).toBe("provider-b");
    } finally {
      await b.close();
    }
  });

  it("returns 404 for an unknown match id", async () => {
    const res = await aggregator.http.inject({ method: "GET", url: "/matches/nope" });
    expect(res.statusCode).toBe(404);
  });
});
