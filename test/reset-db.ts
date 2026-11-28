import { beforeAll } from "vitest";
import pg from "pg";
import { testDatabaseUrl } from "./aggregator.ts";

// Seed rows (match, provider_match) come from migrations and are kept.
beforeAll(async () => {
  const client = new pg.Client({ connectionString: testDatabaseUrl });
  await client.connect();
  try {
    await client.query(
      "TRUNCATE inbound_record, processed_delivery, snapshot, ball, client_view RESTART IDENTITY",
    );
  } finally {
    await client.end();
  }
});
