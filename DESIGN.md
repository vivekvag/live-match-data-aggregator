# Design

One aggregator process takes one live cricket match from two providers, keeps the newest true state from each, and serves one client view. Terms follow [GLOSSARY.md](GLOSSARY.md). Decisions are recorded in [docs/adr](docs/adr).

**Correctness assumption: one Postgres database, not one process.** Every rule lives in a database transaction, so several aggregator processes on the same database stay correct. The one piece of in-process state is Provider B's backoff counter, which only affects timing.

## Database choice

Postgres 16 in docker compose ([ADR 0002](docs/adr/0002-postgres-via-docker-compose.md)), accessed through Drizzle ORM ([ADR 0005](docs/adr/0005-drizzle-orm.md)). Postgres lets the "apply only if strictly newer" rule be one conditional upsert that stays correct under concurrent writers. Tests run against a real Postgres. The cost is that reviewers need Docker.

## Data model

| Table | Key | Holds |
|---|---|---|
| `match` | match id | our match (`match-1001`), seeded |
| `provider_match` | provider, provider match id | maps each provider match id to one match, seeded |
| `inbound_record` | auto id | every delivery and poll response exactly as received, with its outcome |
| `processed_delivery` | provider, delivery id | delivery ids already processed |
| `snapshot` | match, provider | the latest snapshot per provider; history lives in the inbound log |
| `ball` | match, provider, ball id | the newest revision of each ball |
| `client_view` | match | the ready-to-serve score and commentary JSON, plus a view version |

Overs is stored as text and never read by the rules. `occurredAt` and `asOf` are stored for display and never decide what wins.

## Ingestion, concurrency and idempotency

Push and poll share one entry, `ingest()` in `src/aggregator/ingest.ts`. One transaction per update:

1. Look up the provider match id. Unknown: record it and stop (the webhook replies 404).
2. Take `pg_advisory_xact_lock` on the match id ([ADR 0004](docs/adr/0004-per-match-advisory-lock.md)). Updates for one match run one at a time; different matches run in parallel.
3. Append the inbound record.
4. Push only: insert the delivery id into `processed_delivery`. A conflict means duplicate; stop.
5. Snapshot part: upsert that applies only when `(sequence, revision)` is strictly newer than the stored pair for that provider.
6. Ball part: upsert per ball that applies only for a new ball id or a higher revision.
7. Write the outcome (`applied`, `stale` or `absent` per part) on the inbound record.
8. If the primary provider had a part applied, rebuild the client view and bump its version ([ADR 0003](docs/adr/0003-precomputed-client-view-and-raw-inbound-log.md)).

The per-row upserts are already safe under concurrency. The lock exists because the client view is built from several rows: without it, two concurrent balls could each rebuild the view without the other, and one ball would vanish. A test fires 20 parallel deliveries and fails when the lock is removed.

Idempotency has two layers. A repeated delivery id stops at step 4. A replayed or repeated poll body passes step 4 but loses at steps 5 and 6, so it changes nothing and does not bump the view version.

## Push path vs poll path

| | Provider A (push) | Provider B (poll) |
|---|---|---|
| Trigger | `POST /webhooks/provider-a` | timer, default every 2 s |
| Duplicate guard | delivery id | snapshot and ball rules only |
| Balls per update | 0 or 1 | the full list every poll |
| Timestamp stored | delivery `occurredAt` | `asOf`, item `occurredAt` |
| Errors | HTTP reply to A | backoff 2, 4, 8, 16, 30 s, reset on first good tick |

The poller is a `setTimeout` chain: each tick schedules the next only after it finishes, so ticks never overlap. Score and commentary are fetched in parallel and ingested separately, so a failed score does not discard good commentary. A request timeout (1.5 s), non-2xx, network error, non-JSON or schema failure all count as a failed tick, exactly like a 503. Bodies that fail the schema are stored with outcome `rejected`.

## Precedence and conflicts

Provider A is the fixed primary provider ([ADR 0001](docs/adr/0001-fixed-primary-provider-no-failover.md)). The client view is built only from A's snapshot and A's balls, ordered by A's sequence. B is stored under the same rules but not served. Sequences are never compared across providers, and balls are never merged across providers, so there is no cross-provider conflict to resolve. B's data is kept so failover can be added later without a backfill.

`primaryProvider` is an option on `createAggregator()` because tests set it to B: that is how they check B's poll results through the normal read API instead of reading tables. `main.ts` does not expose it, so production always serves A.

Within one provider, a late ball is inserted at its sequence position, and a newer score is served at once without waiting for a gap to fill.

## Failure recovery

**Webhook reply means "durably stored".** 200 is sent only after commit, for applied, stale and duplicate deliveries alike, so A stops retrying. 400 is a malformed body (stored as `rejected`; resending it will not help). 404 is an unknown provider match id. 503 is any storage error; A should retry with the same delivery id.

**Crash around the acknowledgement.** Crash before commit: nothing was stored, A sees no 200, A retries, the retry applies normally. Crash after commit but before the reply: A retries, the delivery id is already in `processed_delivery`, and the reply is 200 `{ duplicate: true }`. Either way, a lost 200 never doubles a ball or rewinds the score.

**Provider errors.** A failed B fetch applies nothing, so B's last good state stays stored, and the served A view is untouched. If A goes quiet, clients keep A's last good state; the read API returns `occurredAt` so an app can show "updated N s ago".

**Restart.** All state is in Postgres. The client view row is read straight back after restart.

## Security

The README requires no authentication, so the webhook has none. In production Provider A would sign the raw body with a per-provider shared secret (HMAC), and we would check the signature before parsing. We would also cap the body size and the commentary text length. Commentary text is stored as given, so clients must escape it before rendering.

## Caching

Each read is one row lookup on `client_view`. Every read sets `ETag: "v<viewVersion>"` and answers `If-None-Match` with 304, so a polling client downloads only real changes. There is no in-process cache; the view row is the unit we would cache at scale.

## First bottleneck

Every applied ball rebuilds the full commentary list: it reads all of the primary provider's balls and rewrites the whole JSON. A T20 has about 240 balls, a one-day match about 600. At 600 balls of about 200 bytes, each ball rewrites about 120 KB, and every client fetches the full 120 KB again because the ETag changed. The fix: append only the new ball to the view (or apply only the corrected entry), and page commentary reads from the `ball` table, for example `?after=<sequence>`, so clients fetch only new balls.

## Scale: hundreds of live matches, heavy reads

**Reads.** 10 M viewers polling every 5 s is 10 M / 5 = **2 M requests per second**. A CDN absorbs this: a 1 to 2 s lifetime per URL, ETags for revalidation. With 500 live matches, 4 read routes each and an origin shield, the origin sees about 500 x 4 x 1 req/s = **2,000 req/s**, served from Redis holding the client view rows. Postgres is off the read path. Paged commentary (above) keeps the CDN bandwidth sane: 2 M req/s x 120 KB would be 240 GB/s; returning only new balls cuts each response to under 1 KB.

**Push fan-out.** To drop polling, clients subscribe with server-sent events or websockets. Each match gets a publish/subscribe channel (for example Redis pub/sub); the ingest transaction publishes the new view version after commit, and edge nodes hold the connections. 10 M connections at about 50 K per node is about 200 nodes.

**Writes.** A ball comes about every 40 s, so A sends 1 to 2 deliveries per minute per match. 500 matches give **about 1,000 push writes per minute**, which is trivial. Polling B every 2 s adds 2 inbound records per poll, so 500 matches add about 500 rows per second, and each poll re-upserts B's whole ball list. Skipping unchanged bodies (hash compare) or a cursor fixes that.

**Inbound log.** At scale it becomes a message log partitioned by match id (for example Kafka). Partitioning by match id keeps per-match order, so one consumer per partition replaces the advisory lock, and replay rebuilds any match.

**Failover.** Not built ([ADR 0001](docs/adr/0001-fixed-primary-provider-no-failover.md)). The rule would be: switch to B when A has sent nothing for 30 s while the match is live. Switch back only when A has been steady for 2 minutes and A's status, innings, runs and wickets equal B's. This uses equality, never comparison, so overs stays opaque and sequences are never compared across providers. Switching swaps the whole commentary list, because balls are never merged.
