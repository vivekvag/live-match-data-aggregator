# Live Match Data Aggregator

Ingests one cricket match (`match-1001`, India vs Australia) from a push provider (A) and a poll provider (B), stores both in Postgres, and serves one score and one commentary list. Provider A is the primary provider. See `DESIGN.md` for the why.

## Try it with Docker (only Docker and curl needed)

```sh
docker compose up --build             # Postgres, aggregator :3000, fake B :4002, fake A posts full-demo then exits
docker compose run --rm test          # all tests, against the same Postgres
docker compose down -v                # stop and wipe the database
```

Run a single scenario: `SCENARIO=worked-example docker compose up fake-a`.

## Try it without Docker for the app (Node 24+)

```sh
./run_local.sh        # Postgres in Docker, Node processes on the host in watch mode; Ctrl+C stops them
./run_local.sh down   # stop Postgres
```

The script creates `.env` from `config.example` on first run, starts Postgres, migrates, then runs the aggregator, fake Provider B (advances every 3 s) and fake Provider A (`full-demo`: 6 deliveries, 1 s apart).

## Verify

1. `watch -n 1 curl -s localhost:3000/matches/match-1001/score`: 94/2, 98/2, 104/2, then 104/3 after the review.
2. `curl -s localhost:3000/matches/match-1001/commentary`: balls 12.3 to 12.6 in sequence order, 12.5 arrived late, 12.4 shows its corrected text.
3. Replay one case: `npm run mock:a -- worked-example`. Scenarios: `ordered`, `duplicate`, `out-of-order`, `delayed-old-snapshot`, `correction`, `worked-example`, `full-demo` (in `src/mock-provider-a/scenarios/`).
4. Restart (`docker compose restart aggregator`, or Ctrl+C and `./run_local.sh`): the stored score and commentary are still served.

If port 5432 or 3000 is taken, edit `.env` (shell env wins over `.env`). All settings are in `config.example`.

## Assumptions

- One match, `match-1001`, seeded and mapped to `a-match-1001` and `b-match-1001`.
- Correctness needs one Postgres database, not one process: every rule runs in a transaction under a per-match lock.
- Runs, wickets and overs are taken from snapshots as given; nothing is computed from commentary. `overs`, `occurredAt` and `asOf` never decide what wins.
- A webhook `200` means the delivery is committed. A provider retries on `503` or no reply with the same `deliveryId`.
- No auth, no UI, no cloud deployment (the assignment does not ask for them).

## Key design decisions

Full reasoning in `DESIGN.md` and `docs/adr/`.

- **Postgres + Drizzle** ([ADR 0002](docs/adr/0002-postgres-via-docker-compose.md), [0005](docs/adr/0005-drizzle-orm.md)): "apply only if strictly newer" is one conditional upsert, safe under concurrent writers.
- **Fixed primary provider, no failover** ([ADR 0001](docs/adr/0001-fixed-primary-provider-no-failover.md)): clients see Provider A; B is stored under the same rules but not served. Sequences are never compared across providers.
- **Per-match advisory lock** ([ADR 0004](docs/adr/0004-per-match-advisory-lock.md)): updates to one match run one at a time, different matches in parallel.
- **Raw inbound log + precomputed client view** ([ADR 0003](docs/adr/0003-precomputed-client-view-and-raw-inbound-log.md)): every delivery and poll is stored with its outcome; reads serve one prebuilt row with an ETag.
- **Two idempotency layers**: delivery id for push; snapshot and ball rules for repeated polls.

## Each component on its own

```sh
cp config.example .env
docker compose up -d --wait postgres
npm install
npm run db:migrate

npm run dev                              # aggregator on :3000, polls B every 2 s
AUTO_ADVANCE_MS=3000 npm run mock:b      # fake Provider B on :4002 (0 = advance only on POST /control/advance)
npm run mock:a -- full-demo              # fake Provider A posts one scenario, then exits
```

Fake A posts to `http://localhost:$PORT/webhooks/provider-a`; set `WEBHOOK_URL` to send elsewhere.

## Tests

Tests use `TEST_DATABASE_URL` (default `postgres://postgres:postgres@localhost:5432/lma_test`) and create that database if it is missing.

```sh
docker compose up -d --wait postgres
npm test
```

## API

### Aggregator (`localhost:3000`)

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/health` | health check |
| GET | `/matches` | matches with status and summary score |
| GET | `/matches/:id` | one match, `404` if unknown |
| GET | `/matches/:id/score` | status, innings, runs, wickets, overs |
| GET | `/matches/:id/commentary` | balls in sequence order, each at its newest revision |
| POST | `/webhooks/provider-a` | Provider A delivery |

Webhook example (snapshot and commentary are both optional):

```sh
curl -s -X POST localhost:3000/webhooks/provider-a \
  -H 'content-type: application/json' \
  -d '{
    "provider": "provider-a",
    "deliveryId": "manual-1",
    "occurredAt": "2026-10-22T14:05:00.000Z",
    "providerMatchId": "a-match-1001",
    "snapshot": {"sequence": 45, "revision": 1, "status": "live", "innings": 1, "runs": 110, "wickets": 3, "overs": "13.1"},
    "commentary": {"ballId": "inn1-13.1", "sequence": 45, "revision": 1, "innings": 1, "over": 13, "ball": 1, "text": "Pulled away for six."}
  }'
```

Replies:

- `200` `{"snapshot": ..., "ball": ...}` with outcomes `applied`, `stale` or `absent`, or `{"duplicate": true}` for a repeated `deliveryId`. A `200` means the delivery is committed.
- `400` bad or non-JSON body of any content type (stored as `rejected`).
- `404` unknown provider match id.
- `413` body over 64 KB (a marker stored as `rejected`).
- `503` database unavailable; `500` any other error. On `503` or no reply, retry with the same `deliveryId`; a retry is safe.

### Fake Provider B (`localhost:4002`)

`GET /provider/matches/b-match-1001/score`, `GET /provider/matches/b-match-1001/commentary`, `POST /control/advance` (next frame), `POST /control/reset` (frame 0).

Frames, in order: start, unchanged, newer score, new commentary, stale score, `503`, recovered. B is stored but not served to clients while A is primary (`PRIMARY_PROVIDER`).
