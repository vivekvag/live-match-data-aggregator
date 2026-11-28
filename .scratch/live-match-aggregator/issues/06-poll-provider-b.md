# 06: Poll Provider B into the same rules

**What to build:** The aggregator polls Provider B on a timer and applies its snapshots and balls with the same rules as push. Repeated or stale polls change nothing, and errors keep the last good state while backing off.

**Blocked by:** 02 (Push snapshots), 03 (Push balls), 05 (Fake Provider B)

**Status:** resolved

- [x] Each tick fetches score and commentary and applies each independently through the same ingestion path, storing each response as an inbound record
- [x] Polling an unchanged body creates no new ball and changes no score
- [x] A stale snapshot with a recent asOf is ignored
- [x] A 503, timeout or schema failure keeps B's last good state and backs off 2, 4, 8 seconds capped at 30; the first success restores the normal interval
- [x] POLL_INTERVAL_MS configures the interval (default 2000); pollOnce() runs one tick for tests
- [x] With Provider A as primary, B's data is stored but not served
- [x] Tests (Provider B as primary): repeated identical polls; stale poll; 503 leaves the last good state in place; recovery after an error
