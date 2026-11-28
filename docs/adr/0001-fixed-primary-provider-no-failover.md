# Fixed primary provider, no automatic failover

Provider A is the configured primary provider; the client view is built only from A's stored state, and during an A outage clients see A's last good state even as it ages. We store Provider B's data the same way but do not serve it. The README accepts this ("serving the last good score from that provider is acceptable") and lists automatic failover as optional, so we spend the time on ordering, duplicates and restarts instead. Sequences are never compared across providers.

## Considered Options

- **Switch to B when A is quiet too long, switch back when A catches up.** Rejected for now. Switching back safely needs a "has A caught up?" test; runs can fall (reviews) and reset (new innings), so the test would have to read innings plus overs as balls bowled, which breaks the rule that overs is opaque. Described in DESIGN.md as the next step.

## Consequences

- A long A outage shows an ageing score. The read API should expose the snapshot timestamp so a client can show "updated N s ago".
