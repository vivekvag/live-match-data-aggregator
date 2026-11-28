import { createAggregator, type AggregatorOptions } from "../src/aggregator/create-aggregator.ts";

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/lma_test";

export function createTestAggregator(options: Partial<AggregatorOptions> = {}) {
  return createAggregator({ databaseUrl: testDatabaseUrl, ...options });
}
