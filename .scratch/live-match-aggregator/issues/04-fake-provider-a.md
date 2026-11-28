# 04: Fake Provider A with scripted scenarios

**What to build:** A reviewer can replay any graded push case against a running aggregator with one command, and tests use the same scenario files, so demo and tests share one source of truth.

**Blocked by:** 03 (Push balls)

**Status:** ready-for-agent

- [ ] A CLI posts a named scenario's deliveries in order to a configurable webhook URL, waiting each delivery's optional delay
- [ ] Scenario files exist for ordered, duplicate, out-of-order, delayed-old-snapshot, correction, worked-example (README's six steps) and full-demo (India vs Australia story)
- [ ] No randomness anywhere; replaying a scenario twice produces the same deliveries
- [ ] The CLI prints each delivery id with the outcome from the reply
- [ ] Test: the worked-example scenario, posted through the seam, produces the README's expected score and commentary after each step
