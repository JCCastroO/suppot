# 0020. Running an answer behind the event stream

Status: Accepted

## Context

`POST /api/messages` streams an answer, and ADR 0002 requires that every started answer is stored exactly once, also when the visitor leaves. Specs 09 and 11 will use the same code: the first adds HTTP errors before the stream and a settlement after it, the second runs without HTTP.

What Next.js 16.5.3 does matters here, read in its source:

- `request.signal` aborts when the response closes before it was finished. The body of the response is cancelled by the same event.
- If the visitor leaves before Next.js starts to read the body, it never reads the body and never cancels it. Only `request.signal` tells.
- Work done when the stream asks for more (`pull`) therefore stops for good in that case, with nothing stored.
- `after()` keeps a pending task alive during a normal shutdown, also when the response was aborted. It prints the error of a failed task with `console.error`, without our logger. A database error holds its parameters, such as the question.

## Decision

**Two steps in the chat feature.**

1. `openAnswer` does everything that can still be an HTTP error: ownership, and saving the question. It returns a `Result` with the conversation id, the question id and the id of the reply. Spec 09 adds the bot check and the reservation here.
2. `writeAnswer(opened, send, signal)` searches, calls the model, checks, saves the reply, and only then sends `done` or `error`. It calls `send` for each event, and its promise ends when the reply is stored. It never rejects.

`writeAnswer` has one place that saves, which all endings reach. Neither function knows about HTTP.

**Ids.** `openAnswer` creates the id of the reply with `randomUUID()`, so that `start` can send it before the reply exists (ADR 0011).

**The handler**, also in the chat feature, starts `writeAnswer` at once and does not wait for the stream to be read. It turns events into text, ignores them once the stream is closed, and registers the promise with `after(() => ending)` before it returns the response.

**Disconnects.** One signal, `AbortSignal.any` of `request.signal` and a controller that the `cancel` of the stream aborts. An answer that the model has completed is stored even if the signal aborts afterwards.

## Alternatives considered

- **An async generator that the stream pulls.** The usual form, but the save depends on someone reading to the end. A visitor who leaves early would leave the question without a reply.
- **A generator that the handler always reads to its end.** Works, but every consumer must know that it may not stop early. With a callback, that mistake cannot be made.
- **Only the `cancel` of the stream.** Misses the visitor who leaves before the body is read.
- **Saving inside `after()`.** Runs only after the response has closed, but `done` must come after the save.
- **A job queue.** Survives a forced kill, but adds infrastructure for a rare case that ADR 0002 accepts.

## Consequences

- Events are kept in memory if the visitor reads slowly. An answer has at most 400 tokens, so the amount is small.
- Work starts inside the handler, so its log lines keep the request id.
- If the save itself fails, the visitor gets `error` and the question stays without a reply. There is no second attempt.
- Spec 11 can call both functions with its own `send`. It will need the retrieved chunks and the usage, which `writeAnswer` can return then.
- A shutdown waits for running answers only as long as the platform allows. Spec 13 or 14 sets that period.
- That Azure's ingress passes a disconnect on is not verified. Check it after the first deployment.
