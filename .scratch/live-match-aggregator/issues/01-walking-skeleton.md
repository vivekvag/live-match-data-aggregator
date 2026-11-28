# 01: Walking skeleton: Postgres, schema, seam, match list

**What to build:** A developer can start Postgres with docker compose, apply the schema and seed data, and build the aggregator through its single test seam. A client can list matches and open one by id. This sets up the test harness every later ticket uses.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] docker compose starts Postgres 16 with a healthcheck
- [x] Drizzle schema and drizzle-kit migration create match, provider_match, inbound_record, processed_delivery, snapshot, ball and client_view (see spec Schema)
- [x] Seed data adds match-1001 and maps provider-a/a-match-1001 and provider-b/b-match-1001 to it
- [x] `createAggregator({ databaseUrl, providerBUrl, pollIntervalMs, primaryProvider })` returns `{ http, pollOnce, close }`; primary provider defaults to Provider A
- [x] GET /health returns 200
- [x] GET /matches lists match-1001 with no score yet
- [x] GET /matches/:id returns the match; an unknown id returns 404
- [x] Vitest runs against a separate test database that is reset before each test file
- [x] Response shapes are zod schemas wired through the Fastify zod type provider
