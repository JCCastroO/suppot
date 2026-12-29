# 0001. Feature dependencies and who accounts for AI cost

Status: Accepted

## Context

Features may import each other through `index.ts`, with no cycles. Chat, document imports and evaluation runs all call the paid API, and all must count toward the monthly cap. The usage API in spec 09 only covers questions. Without a fixed direction, chat, knowledge and usage could easily form a cycle or count the same call twice.

## Decision

The allowed feature graph is:

| Feature | May import |
|---|---|
| `chat` | `knowledge`, `usage` |
| `knowledge` | `usage` |
| `usage` | none |
| `access` | none |

Lint enforces this list, so a cycle cannot be written. Adding an edge requires changing the list in review.

The use case that knows the full cost owns the reservation:

- `chat` reserves before the search embedding and settles embedding and answer together.
- `knowledge.ingestDocument` reserves after chunking, when the token count is known, and before embedding. Upload and command line share this path.
- `knowledge.searchChunks` never reserves. It returns its token usage and its caller accounts for it.

`usage` gains one function beside `reserveQuestion`, for cost with no visitor behind it:

```ts
reserveCost(estimate: CostEstimate): Promise<Result<Reservation, "DEMO_PAUSED">>
```

The chat use case receives who is asking: a visitor (daily limits, bot check and cap) or the evaluation script (cap only). The HTTP route always passes a visitor, so the second form cannot be reached from outside.

Session checks stay in `src/app`: routes and pages call `access`, then the feature. Features do not import `access`.

## Alternatives considered

- **Route handlers orchestrate limits.** Puts business rules in routes, and the command line and evaluation would repeat them.
- **Wrap the AI provider with accounting.** `shared` cannot import `usage`, and one question spans two provider calls that need one reservation.
- **Evaluation uses a fake visitor.** 25 questions exceed the daily limit of 20.

## Consequences

- One reservation per operation, with no double counting.
- Importing documents stops when the cap is reached, with the same code as chat.
- The cap is counted per database. An evaluation run against a local database is not seen by production; the prepaid OpenAI balance remains the shared limit.
