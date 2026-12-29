# Stage 04: OpenAI adapter

## Goal

One small interface for embeddings and streamed answers, so features never depend on the OpenAI SDK.

**Depends on:** 01

## Scope

**In:** interface, OpenAI implementation, fake implementation, errors, usage reporting.

**Out:** prompts, retrieval, cost limits.

## Requirements

1. Only `src/shared/ai` may import `openai`.
2. Model names and reasoning effort must come from configuration.
3. The adapter must return token usage for every call.
4. Embeddings must be requested in batches and returned in input order.
5. A vector whose length is not 1536 must be rejected.
6. Calls must have a timeout and support cancellation with `AbortSignal`.
7. Provider errors must map to a small set of codes. Provider messages go to logs only.
8. Answers must use the Responses API with streaming and `store: false`.
9. Tests must use a deterministic fake.

## Install

```bash
npm i openai
```

## Contract

```ts
interface AiProvider {
  embed(texts: string[], signal?: AbortSignal): Promise<Result<EmbedOutput, AiErrorCode>>;
  streamAnswer(input: AnswerInput, signal?: AbortSignal): AsyncIterable<AnswerEvent>;
}

type EmbedOutput = { vectors: number[][]; usage: TokenUsage };
type AnswerInput = { instructions: string; messages: ChatMessage[]; maxOutputTokens: number };
type AnswerEvent =
  | { type: "delta"; text: string }
  | { type: "completed"; usage: TokenUsage }
  | { type: "failed"; code: AiErrorCode };
type AiErrorCode = "RATE_LIMITED" | "QUOTA_EXHAUSTED" | "TIMEOUT" | "UNAVAILABLE" | "INVALID_REQUEST";
```

## Model settings

| Use | Model | List price per 1M tokens |
|---|---|---|
| Embeddings | `text-embedding-3-small` | $0.02 |
| Answers | `gpt-6-luna` | $0.10 input, $0.50 output |

- `gpt-5-nano` was shut down on 11 December 2026. Do not use it.
- Start with reasoning effort `none`: it is fast and adds no reasoning tokens. Compare with `low` in stage 11.
- Keep prices in one typed table beside the adapter, with the date they were checked. An unknown model must fail validation, or the cost cap would silently stop working.

## Account setup

- Create a separate OpenAI project and key for Suppot.
- Buy the minimum credit and turn off auto-reload. The balance is then the final spending limit.

## Acceptance criteria

- [ ] A manual script embeds two texts and streams one answer.
- [ ] Changing the answer model needs only configuration and a price entry.
- [ ] Cancelling a stream stops the request.
- [ ] `npx vitest run` passes without network access or an API key.
- [ ] Lint fails if a feature imports `openai`.

## Tests

- Batching keeps the order.
- Wrong vector length is rejected.
- Each provider error maps to the right code.

## Suggested PRs

1. Interface, fake and embeddings.
2. Streaming, cancellation and error mapping.

## Watch out for

- The SDK retries some errors by itself. Set the retry count on purpose, and never retry after text was streamed.
- A quota error and a rate limit both return status 429, but only the second is worth retrying.
