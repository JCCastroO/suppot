# 0021. Linking a reply to its question

Status: Accepted

## Context

Spec 02 stores questions and replies as rows of `messages`, with nothing that says which reply belongs to which question. Follow-ups (spec 08) and the list of unanswered questions (spec 12) need the pair.

Time order does not give it. A visitor who presses stop and asks again can have the second question stored before the `error` reply of the first one. A client can also send two questions at once. Ids are random, so they do not order rows with equal timestamps either (ADR 0011).

## Decision

`messages` gets one column:

| Topic | Choice |
|---|---|
| Column | `reply_to_id uuid`, set on assistant messages to the id of the question |
| Null | Allowed. Always null on user messages |
| Foreign key | `messages.id`, `on delete cascade` |
| Unique | Yes. A question has at most one reply. Its index also serves the join and the cascade |

The chat repository always sets it. No check constraint ties it to `role`, and none requires both messages to be in the same conversation: one function writes replies, and it takes both values from the stored question.

Exchanges are ordered by `created_at` and `id` of the question, never of the reply.

## Alternatives considered

- **Order by time.** No migration, but pairs the wrong messages in the cases above.
- **One row per exchange.** The clearest model, but it replaces the tables of spec 02 and the sources that point to them.
- **An empty reply saved with the question and updated later.** Fixes the pair, but adds a pending state that every reader must handle, and a crash would leave it forever.
- **A check constraint on `role`.** Stronger, but existing rows and tests have replies without a question, and only one function writes them.

## Consequences

- One migration that adds a nullable column. No data needs to be moved.
- The database refuses a second reply to the same question, which supports the "exactly once" of ADR 0002.
- A question without a reply is still possible after a forced kill. Queries start from the question and join the reply.
- Spec 12 finds unanswered questions by joining on this column.
