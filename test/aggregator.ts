import pg from "pg";
import { createAggregator, type AggregatorOptions } from "../src/aggregator/create-aggregator.ts";
import { loadScenario } from "../src/mock-provider-a/scenarios.ts";

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/lma_test";

/** A database URL nothing listens on. */
export const downDatabaseUrl = "postgres://postgres:postgres@localhost:1/none";

export function createTestAggregator(options: Partial<AggregatorOptions> = {}) {
  return createAggregator({ databaseUrl: testDatabaseUrl, ...options });
}

/** Empties every table except the seed rows (match, provider_match), which come from migrations. */
export async function resetDb() {
  const client = new pg.Client({ connectionString: testDatabaseUrl });
  await client.connect();
  try {
    await client.query("TRUNCATE inbound_record, processed_delivery, snapshot, ball, client_view RESTART IDENTITY");
  } finally {
    await client.end();
  }
}

/**
 * The newest inbound records, newest first. Inbound records have no read API,
 * so tests that check what was stored for audit read the table.
 */
export async function latestInboundRecords(limit: number) {
  const client = new pg.Client({ connectionString: testDatabaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT provider, kind, body, outcome FROM inbound_record ORDER BY id DESC LIMIT $1",
      [limit],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/** Posts every delivery of a fake Provider A scenario through the webhook, ignoring its delays; returns the reply bodies. */
export async function replayScenario(aggregator: ReturnType<typeof createTestAggregator>, name: string) {
  const replies = [];
  for (const step of loadScenario(name)) {
    const res = await aggregator.http.inject({ method: "POST", url: "/webhooks/provider-a", payload: step.body });
    replies.push(res.json());
  }
  return replies;
}
