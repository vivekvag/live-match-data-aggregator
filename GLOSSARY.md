# Live Match Data Aggregator

Takes one live cricket match from two third-party providers, keeps the newest true state from each, and serves one score and one commentary list to clients.

## Sources

**Provider**:
A third-party company that sends match data. There are two: Provider A (push) and Provider B (poll).
_Avoid_: feed, source, vendor

**Push provider**:
A provider that sends each update to us as it happens (Provider A).
_Avoid_: webhook provider, caller

**Poll provider**:
A provider that never contacts us; we fetch its current state on a timer (Provider B).
_Avoid_: pull provider, board

**Primary provider**:
The one provider whose stored state the client view is built from. Fixed by configuration, not chosen per update.
_Avoid_: boss, main feed, winner

**Delivery**:
One message sent by the push provider, identified by its delivery id. A retry repeats the same delivery id.
_Avoid_: message, event, webhook call

## Match data

**Match**:
The cricket match as clients know it, identified by our own match id.
_Avoid_: game, fixture

**Provider match id**:
The id a provider uses for a match. Each one maps to exactly one match.
_Avoid_: external id, source id

**Snapshot**:
A provider's full current scoreboard for a match at one point: status, innings, runs, wickets, overs. Not a delta.
_Avoid_: score update, score event

**Sequence**:
A provider's own publication counter for a match. Bigger is newer. Counts that provider's publications, not balls, and is never compared across providers.
_Avoid_: update number, ball number, version

**Revision**:
The correction counter for one snapshot sequence or one ball, starting at 1. Bigger replaces smaller.
_Avoid_: version, edit number

**Strictly newer**:
A snapshot whose (sequence, revision) pair is greater than the stored pair from the same provider, comparing sequence first.
_Avoid_: later, more recent, fresher

**Ball**:
One logical delivery bowled, identified by a provider's ball id, carrying its commentary text. A correction keeps the same ball id.
_Avoid_: commentary event, comment, line

**Overs**:
The provider's overs string, such as "12.4". Stored and returned unchanged, never interpreted by the core rules.
_Avoid_: over count, balls bowled

## Serving

**Client view**:
The one score and one ordered commentary list served to clients for a match, built from the primary provider's stored state.
_Avoid_: response, read model, output

**Inbound record**:
One delivery or poll response exactly as received, kept for audit and replay.
_Avoid_: raw event, log line, payload

**Outcome**:
What happened to an inbound record. A whole record can be:
- unknown-match: its provider match id maps to no match, so nothing was applied
- duplicate: a repeated delivery id
- rejected: a delivery that is not JSON, or any body that fails the expected shape
- error: a poll that got no usable response (an HTTP error, a timeout, or a body that is not JSON)

Otherwise its snapshot part and its ball part each get their own outcome: applied, stale, or absent.
_Avoid_: status, result

## States

**Stale**:
A snapshot or ball that is not strictly newer than what is stored for that provider. Ignored, whatever its timestamp says.
_Avoid_: old, late, outdated

**Last good state**:
The most recent stored snapshot and balls from a provider, kept on view while that provider errors or goes quiet.
_Avoid_: cached score, fallback score
