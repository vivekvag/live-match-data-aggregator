# 03: Push balls from Provider A to the commentary API

**What to build:** Provider A's deliveries can carry a ball, and fans see one commentary entry per ball in sequence order with the newest revision's text. Late balls slot in without delaying a newer score, and concurrent deliveries never lose a ball.

**Blocked by:** 02 (Push snapshots)

**Status:** ready-for-agent

- [ ] A delivery's ball part is applied when the ball id is new or its revision is higher; otherwise stale
- [ ] Deliveries with only a snapshot, only a ball, or both are accepted; the reply reports snapshot and ball outcomes separately
- [ ] The client view includes the primary provider's balls sorted by sequence
- [ ] GET /matches/:id/commentary returns one entry per ball (ball id, sequence, revision, innings, over, ball, text, occurred-at); [] before any ball
- [ ] Tests: commentary correction replaces text and keeps one entry
- [ ] Test: an older snapshot arriving after a newer one keeps the newer score while its late ball appears in sequence order
- [ ] Test: a delivery with a stale snapshot and a new ball reports snapshot stale, ball applied
- [ ] Test: two concurrent deliveries adding different balls to the same match both appear in the commentary
