# 0013. OpenAI adapter: library, call endings and retries

Status: Accepted

## Context

Spec 04 puts OpenAI behind the `AiProvider` interface. It leaves open how a cancelled call ends, which failures are retried, and what a caller may assume about cost after a failure. It also asks for two things that conflict with other rules: provider messages in the logs, although they can quote questions, document text or part of the key, and a price table beside the adapter, which `src/shared/config` must read although `config` is the lowest layer (ADR 0012).

## Decision

**Library.** `openai`, runtime, at an exact version (7.82.1 in the spec overview). Only `src/shared/ai` imports it, and lint enforces this. The key, base URL, retries (0) and log level (off) are set in code, so that the SDK's own environment variables cannot redirect requests or log their bodies.

**Import direction inside `shared`.** `ai/prices` <- `config` <- `lib` <- the rest of `ai`. `ai/prices.ts` holds the price table and imports nothing. `config` imports that file directly, never `ai/index.ts`. `ai` and `db` do not import each other. This refines ADR 0012.

**Endings.** `embed` returns a `Result`. `streamAnswer` never throws, and a stream read to its end yields exactly one `completed` or `failed`, as its last event. A caller that stops reading early gets no final event, and the request is aborted.

| Ending | Reported as |
|---|---|
| The caller's signal aborts with a `TimeoutError` (`AbortSignal.timeout`) | `TIMEOUT` |
| The caller's signal aborts for any other reason | `UNAVAILABLE` |
| The adapter's own time limit | `TIMEOUT` |
| Unusable response: wrong vector length or count, or no usage | `INVALID_REQUEST` |
| Answer cut at the token limit, with some text | `completed`, and a warning in the log |
| Answer cut at the token limit, before any text | `failed`, `INVALID_REQUEST` |
| Model refusal | `completed` with no text |
| Content filter | `failed`, `INVALID_REQUEST` |

There is no code for cancellation. The caller owns the signal, so it checks `signal.aborted` before it reads the code. This is how chat logs `client_disconnected` (ADR 0002).

`RATE_LIMITED`, `TIMEOUT` and `UNAVAILABLE` may succeed later. `QUOTA_EXHAUSTED` and `INVALID_REQUEST` will not. `INVALID_REQUEST` is a fault of the app, its configuration or the response, never of the visitor's input.

**Retries.** An embedding batch is retried at most twice, and only after an error response with a rate limit or a 5xx status. A timeout or a connection lost without a response is not retried: OpenAI may have processed and billed it, and a later success would hide that cost. An answer is never retried.

**Cost.** Usage is exact on success and unknown on any failure, including when earlier batches succeeded. The caller then keeps its whole reservation (spec 09, requirement 6).

**Logs.** A failure is logged with the app code, HTTP status, provider code and provider request id. The provider's message is never logged. This replaces the second sentence of spec 04, requirement 7.

**Fake.** `AI_PROVIDER=fake` selects a deterministic provider for tests and for local work without a key. The default is `openai`. Using the fake logs a warning once per process. Nothing blocks it in production mode, because end-to-end tests run a production build. The deployment must not set the variable.

## Alternatives considered

- **Call the HTTP API with `fetch`.** No dependency, but event stream parsing and API types would be written by hand.
- **The Vercel AI SDK.** Supports many providers, which nothing needs, and adds a second abstraction below ours.
- **A `CANCELLED` code.** Explicit, but every consumer would have to handle a code that only repeats the state of its own signal.
- **The SDK's automatic retries.** Less code, but they repeat quota errors, and timeouts whose cost is unknown.
- **The price table in `src/shared/config`.** No import from `ai`, but the spec places it beside the adapter, and a file without imports cannot form a cycle.
- **Provider messages in the logs, with redaction.** Easier to debug, but no pattern reliably finds quoted customer text.
- **Refuse the fake when `NODE_ENV` is `production`.** Also blocks the end-to-end tests.

## Consequences

- A network failure during an import fails the document, and the admin must try again.
- A failed call counts at its worst case against the cap, even if OpenAI billed nothing.
- A caller cannot tell that an answer was cut short; only the log shows it.
- Diagnosing a rejected request needs the provider request id or the manual script.
- Vectors from the fake and from OpenAI are not comparable. Documents must be imported again after changing `AI_PROVIDER` on the same database.
- A change of answer model needs configuration and a price entry, and no other code.
