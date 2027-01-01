# 0026. Running the evaluation through the chat feature

Status: Accepted

## Context

Spec 11 measures answers with the same code path as production. ADR 0001 lets the evaluation ask with the cap only, and ADR 0020 says that it calls `openAnswer` and `writeAnswer` with its own `send`. Three things are still open: where the evaluation code lives, how it sees the retrieved chunks and the token usage, and how a script can load the chat feature.

The last one is a real obstacle. Scripts run with `--conditions=react-server`, because `server-only` throws without it. With that condition, React 19.3.1 does not export `Component`. `src/features/chat/index.ts` also exports `ChatPanel`, which loads `follow-new-text.tsx`, and that file runs `class ... extends Component` when it is loaded. So a script that imports `@/features/chat` stops with a `TypeError`. The other features have no such class, so the existing scripts work. Running such an import on 2026-12-31 gave this error.

## Decision

**Place.** `scripts/eval.ts` is the entry point, and `scripts/evaluation/` holds the question files, their schema, the metrics and the report. It reaches `chat`, `knowledge` and `usage` through their `index.ts`, and `shared` directly. No feature and no lint rule is added. Unit tests sit beside the code, because `tests/` may not import `scripts/`.

**Result of an answer.** `writeAnswer` resolves with a value instead of nothing. The events, the saved rows, the settlement and the log lines stay the same, and `postMessage` ignores the value.

| Field | `answered` | `not_found` | `error` |
|---|---|---|---|
| `chunks`, in order, with similarity and text | yes | yes | only if the search finished |
| `content`, `sources` | yes | yes, with no sources | no |
| `reason`: `below_threshold`, `no_answer` or `no_valid_citation` | no | yes | no |
| `usage`: embedding, input and output tokens | yes | yes | no |
| `errorCode` of the provider, or `INTERNAL_ERROR` | no | no | yes |

It is a union on `outcome`, so an error has no `usage` that could be read as zero. The chunks never go into the object that is logged. The caller computes the cost with the formula of `usage`, which exports it, and measures the time itself.

**Loading the chat feature.** `scripts/eval.ts` first imports a small file that gives React's server build an empty `Component` class if it has none. Nothing is rendered in a script. An end-to-end test runs the real command, so another component that cannot be loaded is found there.

## Alternatives considered

- **An `evaluation` feature slice.** It would need two or three new edges in ADR 0001 and would sit beside the app's features, although nothing in the app may use it.
- **Pass the chunks through a new event.** Production would then have an event that must never reach a visitor.
- **The evaluation searches again to see the scores.** A second paid call, and a second code path that can differ from production.
- **Return the cost from `writeAnswer`.** The chat feature has no use for it.
- **A second public entry of the chat feature for client components.** It removes the cause, but changes ADR 0006, the lint rules, their tests and the page, for one script. Do this if a second script needs the chat feature. Replaced by [ADR 0028](0028-deleting-old-conversations.md): the second script shares the empty class instead.
- **Rewrite `FollowNewText` as a function component.** Only a class can read the page just before new text is added.
- **Run without the `react-server` condition.** `server-only` then throws.

## Consequences

- The evaluation cannot drift from production, because it has no search, prompt or check of its own.
- The script depends on a detail of React's server build. A React update can break it, and the test shows that.
- A failed answer counts against the cap at its reserved cost, and the report shows its real cost as unknown.
- The threshold is decided later, in its own ADR, because it needs the data of the first runs.
