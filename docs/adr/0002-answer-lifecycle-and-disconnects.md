# 0002. Answer lifecycle: storage and settlement, including disconnects

Status: Accepted

## Context

An answer can end in several ways: completed, refused, failed, or abandoned because the visitor pressed stop or lost the connection. Each ending affects stored messages, admin pages and the cost cap. The specs define the outcomes `answered`, `not_found` and `error`, but not what happens when the visitor leaves.

## Decision

Before the stream starts, in this order: validate, check conversation ownership, bot check, reserve cost, save the conversation and the user message. Failures here use HTTP statuses. Everything that calls OpenAI runs inside the stream.

Every started answer then ends exactly once:

| Ending | Stored outcome | Stored content | Reservation |
|---|---|---|---|
| Valid citations | `answered` | checked answer and sources | settled with real usage |
| No chunk above the threshold | `not_found` | fixed text | settled with embedding usage |
| `NO_ANSWER` or no valid citation | `not_found` | fixed text | settled with real usage |
| Search or provider failure | `error` | empty | kept |
| Visitor disconnects or stops | `error` | empty | kept |

- The assistant message and its sources are saved in one transaction, before `done` is sent.
- Partial text is never stored, because its citations were not checked.
- A disconnect aborts the provider call. Saving the ending does not use the aborted signal.
- The route registers the ending with `after()`, so a normal shutdown waits for it.
- Logs record the reason (`client_disconnected` or the provider code).
- Exchanges with outcome `error` are not sent to the model as history.

## Alternatives considered

- **Finish generating after a disconnect.** Contradicts spec 08, requirement 12, and spends money on an unread answer.
- **Add a `cancelled` outcome.** Clearer for the admin, but changes the data model in the spec and every place that reads it. It can be added later as a new enum value.
- **Store nothing until the answer ends.** A crash would lose the question, which the admin wants to see.

## Consequences

- The admin sees a stopped answer as `error`; only the logs tell the two apart.
- Abandoned answers cost the worst case against the cap. The amount is a fraction of a cent, and the error is on the safe side.
- A forced kill can leave a question with no reply. Queries must tolerate that.
