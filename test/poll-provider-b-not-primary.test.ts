import { afterAll, beforeAll, expect, it } from "vitest";
import { startFakeProviderB } from "../src/mock-provider-b/fake-provider-b.ts";
import { createTestAggregator } from "./aggregator.ts";

let fake: Awaited<ReturnType<typeof startFakeProviderB>>;
let aggregator: ReturnType<typeof createTestAggregator>;

beforeAll(async () => {
  fake = await startFakeProviderB();
  aggregator = createTestAggregator({ providerBUrl: fake.url, primaryProvider: "provider-a" });
});
afterAll(async () => {
  await aggregator.close();
  await fake.stop();
});

const read = async (url: string) => (await aggregator.http.inject({ method: "GET", url })).json();
const view = async () => ({
  score: await read("/matches/match-1001/score"),
  commentary: await read("/matches/match-1001/commentary"),
});

it("with Provider A as primary, polling B does not change the served view", async () => {
  const before = await view();
  await aggregator.pollOnce();
  expect(aggregator.nextPollDelayMs()).toBe(2000); // the poll itself succeeded
  expect(await view()).toEqual(before);
  expect(before.score).toMatchObject({ runs: null, servingProvider: "provider-a" });
  expect(before.commentary).toEqual([]);
});
