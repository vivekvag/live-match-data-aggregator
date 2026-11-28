# 07: One-command local run and README

**What to build:** A reviewer can start the whole system with one script, watch the score change, and try every endpoint from the README.

**Blocked by:** 04 (Fake Provider A), 06 (Poll Provider B)

**Status:** ready-for-agent

- [ ] run_local.sh starts Postgres, waits until healthy, installs dependencies on first run, applies migrations
- [ ] It then runs the aggregator, fake Provider B in demo mode and fake Provider A with full-demo together in watch mode with labelled output
- [ ] Ctrl+C stops the Node processes; `./run_local.sh down` stops Postgres
- [ ] README lists commands to start each component on its own, run the tests, and exercise match-1001
- [ ] README has curl examples for every implemented endpoint, including the webhook, matching the real paths
