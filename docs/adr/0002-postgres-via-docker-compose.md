# Postgres via docker compose

We store everything in Postgres 16, started with `docker compose up`, and tests run against a real Postgres rather than a mock. The README allows any single database and SQLite would need no setup, but Postgres lets the "apply only if strictly newer" rule live in one conditional upsert that stays correct under concurrent writers, and it is the store we would keep when discussing hundreds of live matches. The cost is that reviewers need Docker.

## Considered Options

- **SQLite**: zero setup and the same `ON CONFLICT ... WHERE` syntax, but a single writer and a weaker story for the scale discussion.
