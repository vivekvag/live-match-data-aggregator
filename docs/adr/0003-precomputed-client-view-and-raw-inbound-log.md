# Precomputed client view and raw inbound log

Ingestion and reads meet only through the database. Every received delivery or poll response is first appended unchanged to an inbound log, then the rules are applied, and when the primary provider's state changes we rewrite one ready-to-serve client view row per match, all in the same transaction. Reads are then a single row lookup, which is the unit we would later cache, put behind a CDN, or push to subscribers at scale; the inbound log lets us explain any shown score and replay a match, and maps to a message log (for example Kafka) at scale.

## Considered Options

- **Build the client view at read time from snapshot and ball tables**: simpler writes, but every read does the precedence and ordering work, which is the wrong side to load when reads vastly outnumber writes.
- **Add Redis, Kafka or websockets now**: rejected; the README asks for one process and one database, and extra infrastructure is "not an advantage on its own". Described in DESIGN.md instead.
