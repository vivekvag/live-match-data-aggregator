import { afterAll, beforeAll, expect, it } from "vitest";
import { startFakeProviderB } from "../src/mock-provider-b/fake-provider-b.ts";
import { createTestAggregator } from "./aggregator.ts";

let fake: Awaited<ReturnType<typeof startFakeProviderB>>;
beforeAll(async () => {
  fake = await startFakeProviderB();
});
afterAll(() => fake.stop());

const delivery = {
  provider: "provider-a",
  deliveryId: "switch-1",
  occurredAt: "2026-10-22T14:00:01.000Z",
  providerMatchId: "a-match-1001",
  snapshot: { sequence: 1, revision: 1, status: "live", innings: 1, runs: 10, wickets: 1, overs: "1.1" },
};

it("serves the new primary provider's data after a restart with another PRIMARY_PROVIDER", async () => {
  const before = createTestAggregator({ providerBUrl: fake.url, primaryProvider: "provider-a" });
  await before.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: delivery });
  expect(await before.pollOnce()).toBe(0); // B's data is stored, but A is primary
  await before.close();

  const after = createTestAggregator({ providerBUrl: fake.url, primaryProvider: "provider-b" });
  try {
    const score = (await after.http.inject({ method: "GET", url: "/matches/match-1001/score" })).json();
    expect(score).toMatchObject({ runs: 94, wickets: 2, primaryProvider: "provider-b" });
  } finally {
    await after.close();
  }
});
