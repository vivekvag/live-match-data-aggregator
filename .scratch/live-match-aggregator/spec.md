# Spec: Live Match Data Aggregator

Status: ready-for-agent

## Problem Statement

FanCode shows live cricket scores and ball-by-ball commentary, but the data comes from third-party providers that misbehave. Provider A pushes deliveries that it retries, delays, reorders, and later corrects. Provider B must be polled, and it returns the same body repeatedly, sometimes returns an older snapshot carrying a fresh timestamp, and sometimes fails with a 503. A fan watching India vs Australia must never see the score go backwards, see the same ball twice, wait for a late ball before seeing a newer score, or lose the score when a provider fails or the service restarts.

The assignment (see `ASSIGNMENT.md`) also expects the author to defend the design in an interview, including how it would scale to hundreds of concurrent live matches and very heavy read traffic.

## Solution

A single aggregator process backed by Postgres that ingests one match from both providers, applies the same ordering rules to both, and serves one client view per match.

- Every inbound record is saved unchanged, then the rules are applied, all in one transaction per update, under a per-match lock.
- A snapshot is applied only if it is strictly newer, meaning its (sequence, revision) pair beats the one stored for the same provider. A ball's text is replaced only by a higher revision. Timestamps never decide.
- Repeated deliveries from Provider A change nothing.
- Provider A is the fixed primary provider. The client view is built only from A's stored state. During an A outage, clients see A's last good state. Provider B is ingested and stored but not served.
- Clients read one precomputed client view row per match through a small read API with ETags.
- Deterministic fake providers, a one-command local run script, tests through one entry point, and a DESIGN.md with a numbers-based scale section complete the deliverable.

## User Stories

### Fan (client) reading the match

1. As a fan, I want to list the matches the service knows, so that I can pick the one I care about.
2. As a fan, I want each listed match to show its status and a summary score once one exists, so that I can see what is live at a glance.
3. As a fan, I want to open one match and see its current status and score, so that I know where the game stands.
4. As a fan, I want a score endpoint with status, innings, runs, wickets and overs, so that a small widget can show just the score.
5. As a fan, I want the overs shown exactly as the provider sent them (for example "12.4"), so that the display matches what broadcasters show.
6. As a fan, I want the commentary as one entry per ball in sequence order, so that I can read the over as it happened.
7. As a fan, I want a corrected ball to show its corrected text in place, so that I never see both "dropped!" and "caught" for the same ball.
8. As a fan, I want a late ball to appear in its correct position when it arrives, so that the commentary reads in order.
9. As a fan, I want a newer score to appear immediately even if a ball before it is still missing, so that I am never kept waiting for a gap to fill.
10. As a fan, I want the score never to go backwards when an older update arrives late, so that I can trust what I see.
11. As a fan, I want an empty commentary list (not an error) before the first ball, so that the app shows a clean "no commentary yet" state.
12. As a fan, I want a clear client error for an unknown match id, so that a broken link fails visibly.
13. As a fan, I want to know which provider the view is served from and when its snapshot occurred, so that the app can show "updated N seconds ago" during an outage.
14. As a fan, I want the score to stay on screen when a provider is failing, so that an outage does not blank my screen.
15. As a fan, I want the score and commentary to still be there after the service restarts, so that a deploy or crash does not wipe the match.
16. As a fan's app, I want an ETag on every read and a 304 when nothing changed, so that I download only real changes.

### Provider A (push)

17. As Provider A, I want one webhook endpoint that accepts my deliveries, so that I can push each update as it happens.
18. As Provider A, I want a delivery with only a snapshot to be accepted, so that I can send status changes without commentary.
19. As Provider A, I want a delivery with only a ball to be accepted, so that I can send commentary corrections without a snapshot.
20. As Provider A, I want a 200 only after my delivery is durably stored, so that a 200 means I never need to resend.
21. As Provider A, I want a 200 for a delivery id that was already processed, so that my retries stop without changing anything.
22. As Provider A, I want a 200 for a stale delivery, so that I do not retry something that will never apply.
23. As Provider A, I want the reply body to state the outcome of each part (snapshot and ball: applied, stale or absent; or duplicate for the whole delivery), so that I can see what happened.
24. As Provider A, I want a 400 for a malformed body, so that I know resending the same body will not help.
25. As Provider A, I want a 404 for an unknown provider match id, so that a mapping mistake is visible.
26. As Provider A, I want a 503 when the service cannot store my delivery, so that I retry later.
27. As Provider A, I want a retry after a crash around the acknowledgement to be safe, so that a lost 200 never doubles a ball or rewinds the score.
28. As Provider A, I want a higher snapshot revision for the same sequence to be applied, so that score corrections (for example a third-umpire review turning 104/2 into 104/3) reach fans.
29. As Provider A, I want a repeated snapshot with an equal (sequence, revision) ignored while a new ball in the same delivery is still applied, so that each part is judged on its own.

### Provider B (poll)

30. As the operator, I want Provider B polled on a configurable interval (default 2 seconds), so that its data stays fresh.
31. As the operator, I want score and commentary from each poll applied independently, so that one failed call does not discard the other's good data.
32. As the operator, I want polling an unchanged body to create no new ball and change no score, so that repeated polls are harmless.
33. As the operator, I want a stale snapshot from B ignored even when its timestamp is recent, so that timestamps never override sequence and revision.
34. As the operator, I want a 503, timeout or malformed response from B to keep B's last good state and back off (2, 4, 8 seconds, capped at 30), so that a failing provider is not hammered.
35. As the operator, I want polling to return to the normal interval after the first success, so that recovery is quick.
36. As the operator, I want B's snapshots and balls stored under the same rules as A's, so that B is ready if failover is built later.

### Operator and data integrity

37. As the operator, I want every delivery and poll response stored unchanged with its outcome, so that I can explain why a fan saw a given score and replay a match.
38. As the operator, I want rejected bodies stored too, so that malformed provider traffic can be investigated.
39. As the operator, I want two concurrent updates for the same match to end in the same state as if they had arrived one after the other, so that no ball is lost from the client view.
40. As the operator, I want updates for different matches to proceed in parallel, so that one busy match does not slow others.
41. As the operator, I want provider match ids mapped to our match id through seed data, so that adding a match is a data change, not a code change.
42. As the operator, I want a health endpoint, so that I can check the service is up.
43. As the operator, I want sequences never compared across providers, so that two independent counters are never mixed.

### Reviewer and developer

44. As a reviewer, I want one script that starts Postgres, runs migrations, and starts the aggregator and both fake providers, so that I can see the system working in minutes.
45. As a reviewer, I want curl examples for every real endpoint in the README, so that I can try the API by hand.
46. As a reviewer, I want fake Provider A to replay named scenarios (ordered, duplicate, out-of-order, delayed-old-snapshot, correction, worked-example, full-demo) deterministically, so that every graded case can be reproduced exactly.
47. As a reviewer, I want the README's worked example available as its own scenario, so that I can check the six steps against the expected table.
48. As a reviewer, I want fake Provider B to step through fixed frames covering unchanged, newer score, new ball, stale-with-fresh-timestamp, and 503, so that every poll case is reproducible.
49. As a test author, I want to move fake B forward one frame at a time and reset it, so that poll tests do not depend on timing.
50. As a reviewer, I want fake B to also advance on a timer in demo mode, so that the live demo runs unattended.
51. As a developer, I want watch mode for the aggregator and fakes, so that changes reload while I work.
52. As a reviewer, I want one command to run all tests against a real Postgres, so that I can trust the results.
53. As a reviewer, I want DESIGN.md to answer every required topic in about two pages, so that I understand the choices and limits quickly.
54. As an interviewer, I want DESIGN.md to estimate read and write load with numbers and name the first bottleneck, so that the scale discussion starts from concrete figures.
55. As a reviewer, I want correctness assumptions stated (one Postgres database, not one process), so that I know what multi-instance deployment would need.

## Implementation Decisions

### Stack and shape

- TypeScript on Node with Fastify. One package with three entry points (aggregator, fake Provider A, fake Provider B) and a shared core holding the rules that both ingestion paths call.
- Postgres 16 in docker compose; Drizzle ORM with drizzle-kit migrations (ADR 0002, ADR 0005).
- zod schemas for every inbound body and every API response, wired into Fastify through a zod type provider, so validation, response shape and TypeScript types come from one schema each.

### Modules

- **Core rules**: decides the outcome of a snapshot (applied when strictly newer by (sequence, revision) for the same provider, else stale) and of a ball (applied when new ball id or higher revision, else stale). Expressed as conditional upserts so the database enforces them.
- **Ingestion service**: one entry used by both paths. Per update, in one transaction: take the per-match advisory lock (ADR 0004), append the inbound record, for Provider A insert the delivery id into the processed-delivery table (conflict means duplicate, stop), apply the snapshot part and the ball part, set the per-part outcome on the inbound record, and rebuild the client view if the primary provider's state changed.
- **Webhook route** for Provider A, mapping ingestion results to HTTP replies.
- **Poller** for Provider B: fetches score and commentary each tick, applies each through the ingestion service independently, and backs off on failure.
- **Client view builder**: builds the served view from the primary provider's snapshot and balls only, with commentary sorted by that provider's sequence, and bumps a view version.
- **Read API**: serves the client view rows.
- **Aggregator factory**: `createAggregator({ databaseUrl, providerBUrl, primaryProvider })` (primary provider defaults to Provider A) returns `{ http, pollOnce, close }`. `pollOnce()` never throws and returns the count of failed polls in a row; the entry point turns that into the next wait with `nextPollDelayMs`. The production entry point wraps it with a listener and a poll timer; tests use it directly.
- **Fake Provider A**: a CLI that replays a named JSON scenario (ordered list of deliveries, optional delay before each) to a configurable webhook URL.
- **Fake Provider B**: an HTTP server exposing the README's score and commentary endpoints over a fixed list of frames (score body plus commentary body, or "fail with 503"), plus control endpoints to advance and reset, and an optional auto-advance interval for demos.

### Schema

- `match`: our match id and a display name. Seeded with `match-1001`.
- `provider_match`: (provider, provider match id) → match id. Seeded with `provider-a / a-match-1001` and `provider-b / b-match-1001`.
- `inbound_record`: auto id, provider, kind (delivery, poll score, poll commentary), delivery id when present, raw JSON body, outcome, received time.
- `processed_delivery`: primary key (provider, delivery id), processed time.
- `snapshot`: primary key (match id, provider); sequence, revision, status, innings, runs, wickets, overs (text, stored unchanged), occurred-at, updated-at. One latest row per provider; history lives in the inbound log.
- `ball`: primary key (match id, provider, ball id); sequence, revision, innings, over, ball, text, occurred-at.
- `client_view`: primary key match id; serving provider, score fields, snapshot occurred-at, commentary as a JSON list, view version, updated-at.

### Rules (from the glossary)

- Strictly newer: (sequence, revision) compared as a pair, sequence first. (5,1) beats (4,9); (4,2) beats (4,1); (4,1) does not beat (4,1).
- Sequence counts a provider's publications, not balls, and is never compared across providers.
- Overs, over and ball are stored and returned unchanged and never interpreted or validated against each other.
- `occurredAt` and `asOf` are stored and returned for display but never decide which snapshot or revision wins.
- Commentary in the client view comes only from the primary provider; balls are never merged across providers.

### API contract

- `POST /webhooks/provider-a`
  - `200` after commit when the delivery was applied, a duplicate, or stale. The body carries `{ duplicate }` or `{ snapshot: applied | stale | absent, ball: applied | stale | absent }`.
  - `400` for a malformed body (stored with outcome rejected).
  - `404` for an unknown provider match id.
  - `503` when the database is unavailable.
- `GET /matches`: match id, status, and summary score once one exists.
- `GET /matches/:id`: status, score, serving provider, snapshot occurred-at.
- `GET /matches/:id/score`: status, innings, runs, wickets, overs, serving provider, occurred-at.
- `GET /matches/:id/commentary`: ordered list of { ball id, sequence, revision, innings, over, ball, text, occurred-at }; `[]` before any ball.
- Read endpoints return an `ETag` derived from the view version and honour `If-None-Match` with `304`. Unknown match id returns `404`.
- `GET /health`.

### Provider precedence and failure

- Provider A is the fixed primary provider (ADR 0001). The client view never switches to B. During an A outage it keeps A's last good state.
- Webhook acknowledgement means "durably stored". A crash after commit but before the reply leads to a retry, which the processed-delivery key turns into a no-op.
- Poller backoff on 503, timeout or schema failure: 2, 4, 8 seconds, capped at 30, reset after a success.

### Local run

- docker compose runs Postgres only.
- A `run_local.sh` script starts Postgres, waits for it to be healthy, installs dependencies on first run, applies migrations, then runs the aggregator, fake B in demo mode and fake A with the full-demo scenario together in watch mode with labelled output. Ctrl+C stops the Node processes; a `down` argument stops Postgres.

### DESIGN.md

About two pages answering each required topic: database choice, data model, concurrency, idempotency, push vs poll differences, precedence and conflicts, failure recovery, caching, first bottleneck, and scale. The scale section (about half a page) works from numbers:
- reads: 10 M viewers polling every 5 s ≈ 2 M requests per second, absorbed by a CDN with a 1–2 s lifetime and ETags, with Redis holding client view rows at the origin
- push fan-out: server-sent events or websockets via per-match publish/subscribe
- writes: about one update per ball per provider; hundreds of matches stay at a few hundred writes per minute
- the inbound log becomes a match-partitioned message log
- the failover switch-back rule from ADR 0001
- first bottleneck: rebuilding the full commentary JSON on every ball as a match nears about 600 balls; the fix is appending only the newest ball to the view

## Testing Decisions

- **One seam.** Every test drives the aggregator through `createAggregator()`: HTTP requests via Fastify inject, `pollOnce()` for Provider B, and `close()` plus a fresh `createAggregator()` for restarts. Tests assert only what a provider or client observes (reply status and body, and read API responses), never table contents or internal functions. Exception: `error` and `rejected` outcomes have no API surface, so a few tests read the inbound record log for them.
- Real Postgres from docker compose, using a separate test database reset before each test file. Vitest as the runner.
- Poll tests set Provider B as the primary provider so its stored state is observable through the normal read API; production keeps Provider A as primary.
- Fake Provider B runs in-process during tests and is advanced with its control endpoint. Fake Provider A's scenario files are loaded and their deliveries posted through the seam, so tests and demo share one source of truth.
- Required cases:
  1. ordered ingestion
  2. duplicate push delivery
  3. an older snapshot arriving after a newer one, with the late ball still returned in sequence order
  4. a commentary correction
  5. repeated identical polls
  6. a stale poll (older tuple, fresh timestamp)
  7. a provider error leaving the last good state in place
  8. a restart against the same database
- Additional cases:
  - the README's six-step worked example end to end
  - a snapshot correction (same sequence, higher revision) being applied
  - two concurrent deliveries adding different balls to the same match, both present afterwards
  - malformed webhook body returns 400
  - unknown match returns 404
  - ETag and 304
- Prior art: none. The repo is new, so these tests set the pattern.

## Out of Scope

- Automatic failover to Provider B and switching back (described in DESIGN.md per ADR 0001).
- Multiple aggregator instances, Redis, Kafka, CDN, websockets or server-sent events (described in DESIGN.md per ADR 0003).
- Computing runs, wickets or overs from commentary, or validating over and ball against overs.
- Merging commentary across providers.
- Long chains of historical corrections beyond keeping the latest revision.
- Authentication, user accounts, a frontend, cloud deployment, production observability.
- Retention or pruning of the inbound log.

## Further Notes

- Vocabulary follows `GLOSSARY.md`: provider, primary provider, delivery, snapshot, sequence, revision, strictly newer, ball, stale, last good state, client view, inbound record, outcome.
- Decisions recorded in `docs/adr/0001`–`0005`.
- The worked example used in docs and demos is India vs Australia: #41 94/2 (12.3), #42 98/2 (12.4), #42 repeated, #44 104/2 (12.6), late #43 99/2 (12.5), #44 revision 2 104/3 after a review; ball 12.4 corrected from "dropped!" to "caught".
