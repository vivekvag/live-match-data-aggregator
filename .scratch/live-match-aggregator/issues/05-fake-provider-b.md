# 05: Fake Provider B with frames

**What to build:** Provider B's polling endpoints exist as a deterministic fake that tests can step through and demos can run unattended.

**Blocked by:** 01 (Walking skeleton)

**Status:** resolved

- [x] GET /provider/matches/:id/score and /commentary return the README's response shapes for b-match-1001
- [x] A fixed list of frames covers: unchanged response, newer score, new commentary item, stale snapshot with a fresh asOf, and a 503 error
- [x] POST control endpoints advance one frame and reset to the first frame
- [x] An optional auto-advance interval moves frames on a timer for demos
- [x] Can be started in-process from a test and stopped cleanly
