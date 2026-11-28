# 01: Walking skeleton: Postgres, schema, seam, match list

**What to build:** A developer can start Postgres with docker compose, apply the schema and seed data, and build the aggregator through its single test seam. A client can list matches and open one by id. This sets up the test harness every later ticket uses.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] docker compose starts Postgres 16 with a healthcheck
- [ ] Drizzle schema and drizzle-kit migration create match, provider_match, inbound_record, processed_delivery, snapshot, ball and client_view (see spec Schema)
- [ ] Seed data adds match-1001 and maps provider-a/a-match-1001 and provider-b/b-match-1001 to it
- [ ] `createAggregator({ databaseUrl, providerBUrl, pollIntervalMs, primaryProvider })` returns `{ http, pollOnce, close }`; primary provider defaults to Provider A
- [ ] GET /health returns 200
- [ ] GET /matches lists match-1001 with no score yet
- [ ] GET /matches/:id returns the match; an unknown id returns 404
- [ ] Vitest runs against a separate test database that is reset before each test file
- [ ] Response shapes are zod schemas wired through the Fastify zod type provider
