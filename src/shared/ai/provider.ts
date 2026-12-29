import type { Result } from "@/shared/lib/result";

// The contract between the features and an AI provider (spec 04, ADR 0013).

/** The length of every embedding vector. */
export const embeddingDimensions = 1536;

export type ChatMessage = { role: "user" | "assistant"; content: string };

/** For embeddings `outputTokens` is 0. */
export type TokenUsage = { inputTokens: number; outputTokens: number };

export type EmbedOutput = { vectors: number[][]; usage: TokenUsage };

export type AnswerInput = {
  instructions: string;
  messages: ChatMessage[];
  maxOutputTokens: number;
};

export type AnswerEvent =
  | { type: "delta"; text: string }
  | { type: "completed"; usage: TokenUsage }
  | { type: "failed"; code: AiErrorCode };

/**
 * `RATE_LIMITED`, `TIMEOUT` and `UNAVAILABLE` may succeed later.
 * `QUOTA_EXHAUSTED` and `INVALID_REQUEST` will not. `INVALID_REQUEST` is a fault
 * of the app, its configuration or the response, never of the visitor's input.
 */
export type AiErrorCode =
  | "RATE_LIMITED"
  | "QUOTA_EXHAUSTED"
  | "TIMEOUT"
  | "UNAVAILABLE"
  | "INVALID_REQUEST";

/**
 * How a call ends (ADR 0013):
 *
 * - A call cancelled by its signal ends with `TIMEOUT` when the signal's reason
 *   is a `TimeoutError` (`AbortSignal.timeout`), and with `UNAVAILABLE` for any
 *   other reason. There is no code for cancellation: a caller checks its own
 *   `signal.aborted` before it reads the code.
 * - The provider's own time limit ends with `TIMEOUT`.
 * - An unusable response (wrong vector length or count, or no usage) ends with
 *   `INVALID_REQUEST`.
 * - Usage is exact on success and unknown on any failure.
 */
export interface AiProvider {
  /** The vectors are in the order of `texts`. */
  embed(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<Result<EmbedOutput, AiErrorCode>>;

  /**
   * Never throws. A stream read to its end yields exactly one `completed` or
   * `failed`, as its last event. A caller that stops reading early gets no final
   * event, and the request is aborted.
   *
   * An answer cut at the token limit is `completed` if it has some text, and
   * `INVALID_REQUEST` if not. A model refusal is `completed` with no text. A
   * content filter is `INVALID_REQUEST`.
   */
  streamAnswer(
    input: AnswerInput,
    signal?: AbortSignal,
  ): AsyncIterable<AnswerEvent>;
}

/** The code of a call that its signal cancelled. For providers only. */
export function abortedCode(signal: AbortSignal): "TIMEOUT" | "UNAVAILABLE" {
  return signal.reason?.name === "TimeoutError" ? "TIMEOUT" : "UNAVAILABLE";
}
