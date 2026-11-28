# Drizzle ORM with drizzle-kit migrations

We access Postgres through Drizzle ORM and manage the schema with drizzle-kit. Drizzle keeps queries close to SQL, so the two rules that matter stay visible in code: the strictly-newer upsert (`onConflictDoUpdate` with a `setWhere` on `(sequence, revision)`) and the per-match `pg_advisory_xact_lock` via its `sql` helper.

## Considered Options

- **Prisma**: its `upsert` has no conditional WHERE on conflict and it has no advisory-lock API, so both core rules would fall back to raw SQL, leaving an ORM that hides exactly the queries a reviewer asks about.
- **Plain SQL with the `pg` driver**: equally clear, but loses typed schemas and generated migrations.
