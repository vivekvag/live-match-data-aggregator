# Design

Terms follow [GLOSSARY.md](GLOSSARY.md); decisions are in [docs/adr](docs/adr).

**Correctness assumes one Postgres database, not one process.** Every rule runs in a transaction, so several processes on one database stay correct. The only in-process state is B's backoff counter, which affects timing only.

## Database choice

Postgres 16 in docker compose ([ADR 0002](docs/adr/0002-postgres-via-docker-compose.md)) through Drizzle ORM ([ADR 0005](docs/adr/0005-drizzle-orm.md)). "Apply only if strictly newer" is one conditional upsert, correct under concurrent writers. Cost: reviewers need Docker.

## Data model

| Table | Key | Holds |
|---|---|---|
| `match` | match id | our match (`match-1001`), seeded |
| `provider_match` | provider, provider match id | maps each provider match id to one match, seeded |
| `inbound_record` | auto id | each delivery and poll response, with its outcome |
| `processed_delivery` | provider, delivery id | delivery ids already processed |
| `snapshot` | match, provider | the latest snapshot per provider |
| `ball` | match, provider, ball id | the newest revision of each ball |
| `client_view` | match | served score and commentary JSON, view version |

Overs, `occurredAt` and `asOf` are stored for display and never decide what wins.

## Ingestion, concurrency and idempotency

Push and poll share one entry, `ingest()` in `src/aggregator/ingest.ts`. One transaction per update:

1. Look up the provider match id. Unknown: record `unknown-match`, stop (webhook replies 404).
2. Take `pg_advisory_xact_lock` on the match id ([ADR 0004](docs/adr/0004-per-match-advisory-lock.md)): one match at a time, matches in parallel.
3. Append the inbound record.
4. Push only: insert the delivery id into `processed_delivery`; a conflict means duplicate, stop.
5. Upsert the snapshot only when `(sequence, revision)` is strictly newer than the stored pair.
6. Upsert each ball only for a new ball id or a higher revision.
7. Write the outcome (`applied`, `stale` or `absent` per part).
8. If a primary provider part applied, rebuild the client view and bump its version ([ADR 0003](docs/adr/0003-precomputed-client-view-and-raw-inbound-log.md)).

The lock exists because the view is built from many rows: without it, two concurrent balls could each rebuild the view without the other. A test with 20 parallel deliveries fails without it.

Idempotency has two layers. A repeated delivery id stops at step 4. A repeated poll body loses at steps 5 and 6, so it changes nothing and keeps the view version.

## Push path vs poll path

| | Provider A (push) | Provider B (poll) |
|---|---|---|
| Trigger | `POST /webhooks/provider-a` | timer, default every 2 s |
| Duplicate guard | delivery id | snapshot and ball rules |
| Balls per update | 0 or 1 | the full list every poll |
| Errors | HTTP reply to A | backoff 2, 4, 8, 16, 30 s, reset on success |

Poll ticks are a `setTimeout` chain, so they never overlap. Score and commentary are ingested separately: a failed score keeps good commentary. A non-2xx, a timeout (1.5 s), a network error, a body over 1 MB or a non-JSON body is stored with outcome `error`; a body that fails the schema or names another match is stored as `rejected`. Either one, or a database error, fails the tick; the other part and the other matches still run.

## Precedence and conflicts

The primary provider is fixed by configuration (`PRIMARY_PROVIDER`, default Provider A, [ADR 0001](docs/adr/0001-fixed-primary-provider-no-failover.md)). Changing it takes a restart, which rebuilds views built from the old provider. The client view is built only from its snapshot and balls, ordered by its sequence. The other provider is stored under the same rules but not served, so failover needs no backfill. Sequences and balls are never compared or merged across providers, so there is no cross-provider conflict.

A late ball slots in at its sequence; a newer score is served at once.

## Failure recovery

**A 200 means "durably stored".** Sent after commit, for applied, stale and duplicate alike. 400 is a malformed or non-JSON body of any content type (stored as `rejected`). 413 is a body over 64 KB (a marker stored as `rejected`). 404 is an unknown provider match id. 503 means the database is unreachable; A retries with the same delivery id. 500 is any other error, which a retry will not fix.

**Crash around the reply.** Before commit: nothing stored, A retries and it applies. After commit: the retry gets 200 `{ duplicate: true }`. A lost 200 never doubles a ball or rewinds the score.

**Provider errors.** A failed fetch applies nothing, so the last good state stays; `occurredAt` lets an app show "updated N s ago".

**Restart.** All state, including the view row, is in Postgres.

## Security

No authentication, as allowed; production would check an HMAC signature from A before parsing. Bodies are capped at 64 KB, ball text at 2000 characters. Clients must escape text.

## Caching

Each read is one `client_view` row lookup. It sets `ETag: "v<viewVersion>"` and answers a matching `If-None-Match` (weak tags, lists and `*` included) with 304.

## First bottleneck

Every applied ball rebuilds the full commentary list: at 600 balls of about 200 bytes, each ball rewrites 120 KB and every client downloads it again. The fix: append only the new ball to the view, and page commentary reads from `ball` (`?after=<sequence>`) so clients fetch only new balls.

## Scale: hundreds of live matches, heavy reads

**Reads.** 10 M viewers polling every 5 s is **2 M requests per second**. A CDN with a 1 to 2 s lifetime and ETags absorbs it. With 500 matches, 4 routes and an origin shield, the origin sees 500 x 4 x 1 = **2,000 req/s**, served from Redis holding view rows.

**Push fan-out.** Clients subscribe over server-sent events or websockets; ingest publishes the new view version to a per-match pub/sub channel after commit. 10 M connections at 50 K per node is about 200 edge nodes.

**Writes.** A sends 1 to 2 deliveries per minute per match (a ball every 40 s): 500 matches is **about 1,000 push writes per minute**. Polling is the heavy part: each B poll writes 2 inbound records even when nothing changed, about **1 row per second per match** at a 2 s interval, so 500 matches is **about 500 rows per second**, and each poll re-upserts B's whole ball list. The production fix is to store only changed poll bodies (compare a hash with the last body) and skip unchanged upserts.

**Inbound log.** Becomes a message log partitioned by match id (for example Kafka): one consumer per partition keeps per-match order, replaces the lock, and replay rebuilds any match.

**Failover.** Not built ([ADR 0001](docs/adr/0001-fixed-primary-provider-no-failover.md)). Rule: switch to B when A sends nothing for 30 s during a live match; switch back when A has been steady for 2 minutes and its status, innings, runs and wickets equal B's. Equality keeps overs opaque and sequences per provider. Switching swaps the whole commentary list.
