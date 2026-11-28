# 02: Push snapshots from Provider A to the score API

**What to build:** Provider A can POST deliveries carrying a snapshot, and fans see the newest strictly-newer score through the read API. Repeats, stale snapshots, malformed bodies and unknown matches are handled, and the score survives a restart.

**Blocked by:** 01 (Walking skeleton)

**Status:** ready-for-agent

- [ ] POST /webhooks/provider-a validates the body with zod; a malformed body returns 400 and is stored as an inbound record with outcome rejected
- [ ] An unknown provider match id returns 404
- [ ] Each delivery is stored as an inbound record, then applied in one transaction under the per-match advisory lock (ADR 0004)
- [ ] A repeated provider + delivery id returns 200 with outcome duplicate and changes nothing
- [ ] A snapshot is applied only when strictly newer by (sequence, revision) for the same provider; otherwise outcome stale and 200
- [ ] A same-sequence, higher-revision snapshot is applied (score correction)
- [ ] The reply body reports the per-part outcome (snapshot applied, stale or absent)
- [ ] Database unavailable returns 503
- [ ] The client view row is rebuilt from the primary provider's snapshot and its view version bumped
- [ ] GET /matches/:id/score and GET /matches/:id return status, innings, runs, wickets, overs (unchanged string), serving provider and occurred-at; GET /matches shows the summary score
- [ ] Read endpoints send an ETag from the view version and return 304 for a matching If-None-Match
- [ ] Tests: ordered ingestion; duplicate delivery; older snapshot after newer; snapshot correction; malformed body; unknown match; ETag/304
- [ ] Test: restart against the same database (close, create a new aggregator, same score returned)
