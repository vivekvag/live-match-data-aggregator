# 08: DESIGN.md

**What to build:** Reviewers and interviewers can understand every choice and limit in about two pages, with the scale discussion grounded in numbers.

**Blocked by:** 06 (Poll Provider B)

**Status:** ready-for-agent

- [ ] Covers: database choice, data model, concurrency, idempotency, push vs poll differences, precedence and conflict handling, failure recovery (crash around the acknowledgement, provider errors), caching, first bottleneck, and scale
- [ ] States the correctness assumption: one Postgres database, not one process
- [ ] Scale section (about half a page) estimates reads (10 M viewers polling every 5 s ≈ 2 M requests per second, CDN with ETags, Redis at origin), push fan-out, write volume, the inbound log as a match-partitioned message log, and the failover switch-back rule from ADR 0001
- [ ] Names the first bottleneck: rebuilding the full commentary JSON per ball near about 600 balls, and the fix
- [ ] Explains why primaryProvider is configurable and why B is stored but not served
- [ ] Links ADRs 0001–0005 and uses GLOSSARY.md terms
