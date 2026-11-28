# Per-match advisory lock around ingestion

Each ingest transaction first takes `pg_advisory_xact_lock` on its match id, so updates for one match apply one at a time while different matches run in parallel. The conditional upserts already protect each snapshot and ball row, but the client view is rebuilt from several rows: two concurrent updates adding different balls could each rebuild the view without the other's ball, and the last writer would drop one. Correctness assumes one Postgres database, not one aggregator process.

## Considered Options

- **Conditional upserts only**: correct per row, but can lose a ball from the client view under concurrency.
- **SERIALIZABLE isolation with retry**: also correct, but adds retry loops for a write rate (about one update per ball) that never needs them.
