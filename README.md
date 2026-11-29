# Live Match Data Aggregator

Ingests one cricket match (`match-1001`, India vs Australia) from a push provider (A) and a poll provider (B), stores both in Postgres, and serves one score and one commentary list. Provider A is primary. See `DESIGN.md` for the why.

## Run (needs Docker and curl)

```sh
docker compose up --build      # Postgres, aggregator :3000, fake B :4002; fake A posts full-demo, then exits
docker compose run --rm test   # all tests
docker compose down -v         # stop and wipe the database
```

Ports taken? Set `PORT`, `PROVIDER_B_PORT` or `POSTGRES_PORT` before `up`.

## Verify

1. `watch -n 1 curl -s localhost:3000/matches/match-1001/score`: 94/2, 98/2, 104/2, then 104/3 after the review.
2. `curl -s localhost:3000/matches/match-1001/commentary`: balls 12.3 to 12.6 in sequence order; 12.5 arrived late, 12.4 shows its corrected text.
3. Replay one scenario: `SCENARIO=worked-example docker compose up fake-a`. Others: `ordered`, `duplicate`, `out-of-order`, `delayed-old-snapshot`, `correction`, `full-demo` (in `src/mock-provider-a/scenarios/`).
4. `docker compose restart aggregator`: the same score and commentary are still served.

## Run without Docker for the app (Node 24+)

```sh
./run_local.sh        # Postgres in Docker, the three Node processes on the host; Ctrl+C stops the Node processes
./run_local.sh down   # then stop Postgres
npm test              # with Postgres up
```

Settings are in `config.example` (copied to `.env` on first run). Fake A posts to `http://localhost:$PORT/webhooks/provider-a` unless `WEBHOOK_URL` is set.

## Assumptions

- One match, `match-1001`, seeded and mapped to `a-match-1001` and `b-match-1001`.
- Correctness needs one Postgres database, not one process: every update runs in a transaction under a per-match lock.
- Scores come from snapshots as given, never from commentary. `overs`, `occurredAt` and `asOf` never decide what wins.
- No auth, UI or cloud deployment (not asked for).

## Key design decisions

Details in `DESIGN.md` and `docs/adr/`.

- **Postgres + Drizzle** ([0002](docs/adr/0002-postgres-via-docker-compose.md), [0005](docs/adr/0005-drizzle-orm.md)): "apply only if strictly newer" is one conditional upsert, safe under concurrent writers.
- **Fixed primary provider, no failover** ([0001](docs/adr/0001-fixed-primary-provider-no-failover.md)): clients see A; B is stored under the same rules but not served. Sequences are never compared across providers.
- **Per-match advisory lock** ([0004](docs/adr/0004-per-match-advisory-lock.md)): one match updates one at a time, matches in parallel.
- **Inbound log + precomputed view** ([0003](docs/adr/0003-precomputed-client-view-and-raw-inbound-log.md)): every delivery and poll is stored with its outcome; reads serve one prebuilt row with an ETag.
- **Idempotency**: delivery id for push; snapshot and ball rules for repeated polls.

## API

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/health` | health check |
| GET | `/matches` | matches with status and summary score |
| GET | `/matches/:id` | one match, `404` if unknown |
| GET | `/matches/:id/score` | status, innings, runs, wickets, overs |
| GET | `/matches/:id/commentary` | balls in sequence order, newest revision each |
| POST | `/webhooks/provider-a` | one Provider A delivery |

```sh
curl -s -X POST localhost:3000/webhooks/provider-a -H 'content-type: application/json' -d '{
  "provider": "provider-a", "deliveryId": "manual-1", "occurredAt": "2026-10-22T14:05:00.000Z", "providerMatchId": "a-match-1001",
  "snapshot": {"sequence": 45, "revision": 1, "status": "live", "innings": 1, "runs": 110, "wickets": 3, "overs": "13.1"},
  "commentary": {"ballId": "inn1-13.1", "sequence": 45, "revision": 1, "innings": 1, "over": 13, "ball": 1, "text": "Pulled away for six."}
}'
```

`snapshot` and `commentary` are each optional. Webhook replies:

- `200`: committed. Body has `applied`, `stale` or `absent` per part, or `{"duplicate": true}` for a repeated `deliveryId`.
- `400` bad body, `413` over 64 KB (both stored as `rejected`), `404` unknown provider match id.
- `503` database down, `500` other error. On `503` or no reply, retry with the same `deliveryId`; it is safe.

**Fake Provider B** (`:4002`): `GET /provider/matches/b-match-1001/score`, `.../commentary`, `POST /control/advance`, `POST /control/reset`. Frames: start, unchanged, newer score, new commentary, stale score, `503`, recovered.
