# Live Match Data Aggregator

Ingests one cricket match (`match-1001`, India vs Australia) from a push provider (A) and a poll provider (B), stores both in Postgres, and serves one score and one commentary list. Provider A is the primary provider. See `DESIGN.md` for the why.

Needs Node 24+, Docker, and curl.

## One command

```sh
./run_local.sh        # start everything, Ctrl+C stops the Node processes
./run_local.sh down   # stop Postgres
```

The script:

1. copies `config.example` to `.env` on first run (edit `.env` to change ports; shell env wins over `.env`)
2. starts Postgres with Docker Compose and waits until it is healthy
3. runs `npm install` if `node_modules` is missing
4. applies migrations
5. runs the aggregator, fake Provider B (auto advancing every 3 s) and fake Provider A (`full-demo` scenario) in watch mode, with output labelled `[aggregator]`, `[fake-b]`, `[fake-a]`

Fake A waits until the aggregator answers, then posts 6 deliveries 1 s apart. Watch the score move:

```sh
watch -n 1 curl -s localhost:3000/matches/match-1001/score
```

If port 5432 is taken, set `POSTGRES_PORT` and the port in `DATABASE_URL` in `.env`.

## Each component on its own

```sh
cp config.example .env
docker compose up -d --wait postgres
npm install
npm run db:migrate

npm run dev                              # aggregator on :3000, polls B every 2 s
npm run mock:b                           # fake Provider B on :4002, frames move on POST /control/advance
AUTO_ADVANCE_MS=3000 npm run mock:b      # fake Provider B, frames move every 3 s
npm run mock:a -- full-demo              # fake Provider A posts one scenario to the aggregator on PORT, then exits
```

Fake A scenarios: `ordered`, `duplicate`, `out-of-order`, `delayed-old-snapshot`, `correction`, `worked-example`, `full-demo`. Files live in `src/mock-provider-a/scenarios/`.

Settings (see `config.example`): `DATABASE_URL`, `TEST_DATABASE_URL`, `POSTGRES_PORT`, `PORT`, `PROVIDER_B_URL`, `POLL_INTERVAL_MS`, `PRIMARY_PROVIDER`, `PROVIDER_B_PORT`, `AUTO_ADVANCE_MS`. An empty setting takes its default. Fake A posts to `http://localhost:$PORT/webhooks/provider-a` unless `WEBHOOK_URL` is set.

## Tests

Tests need Postgres. They use `TEST_DATABASE_URL` (default `postgres://postgres:postgres@localhost:5432/lma_test`) and create that database if it is missing.

```sh
docker compose up -d --wait postgres
npm test
```

## Exercise match-1001

1. `./run_local.sh`
2. `curl -s localhost:3000/matches/match-1001/score` a few times: 94/2, 98/2, 104/2, then 104/3 after the review.
3. `curl -s localhost:3000/matches/match-1001/commentary`: balls 12.3 to 12.6 in sequence order, 12.5 arrived late, 12.4 shows its corrected text.
4. Replay a single case: `npm run mock:a -- worked-example`.
5. Ctrl+C, run `./run_local.sh` again: the stored score and commentary are still served.

## API

### Aggregator (`localhost:3000`)

```sh
# Health check
curl -s localhost:3000/health

# List matches with status and summary score
curl -s localhost:3000/matches

# One match
curl -s localhost:3000/matches/match-1001

# Current status, innings, runs, wickets, overs
curl -s localhost:3000/matches/match-1001/score

# Commentary: the balls in sequence order, each at its newest revision
curl -s localhost:3000/matches/match-1001/commentary

# Unknown match: 404
curl -s localhost:3000/matches/nope

# Provider A webhook: one delivery (snapshot and commentary are both optional)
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

Webhook replies `200` with `{"snapshot": ..., "ball": ...}` outcomes (`applied`, `stale` or `absent`) or `{"duplicate": true}` for a repeated `deliveryId`. Send the same command twice to see the duplicate. `400` means a bad or non-JSON body of any content type (stored as `rejected`), `404` an unknown provider match id, `413` a body over 64 KB (a marker stored as `rejected`), `503` the database is unavailable, `500` any other error. A `200` means the delivery is committed. On `503` or no reply, retry with the same `deliveryId`; a retry is safe.

### Fake Provider B (`localhost:4002`)

```sh
curl -s localhost:4002/provider/matches/b-match-1001/score
curl -s localhost:4002/provider/matches/b-match-1001/commentary
curl -s -X POST localhost:4002/control/advance   # next frame
curl -s -X POST localhost:4002/control/reset     # back to frame 0
```

Frames, in order: start, unchanged, newer score, new commentary, stale score, `503`, recovered. B is stored but not served to clients while A is primary (`PRIMARY_PROVIDER`).
