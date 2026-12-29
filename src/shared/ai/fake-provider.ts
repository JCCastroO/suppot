import { createHash } from "node:crypto";

import { err, ok } from "@/shared/lib/result";

import {
  abortedCode,
  embeddingDimensions,
  type AiErrorCode,
  type AiProvider,
} from "./provider";

// A deterministic provider for tests and for local work without a key
// (ADR 0013). It makes no network call.

export type FakeProviderOptions = {
  /** The pieces of the answer. */
  deltas?: string[];
  /** `embed` fails with this code. */
  embedError?: AiErrorCode;
  /** `streamAnswer` fails with this code, after `afterDeltas` deltas (0). */
  streamError?: { code: AiErrorCode; afterDeltas?: number };
};

const defaultDeltas = ["This is an answer ", "from the fake provider ", "[1]."];

const failureMessage = "The fake provider could not complete the call.";

/**
 * Each distinct lowercase word sets one position, so texts that share words are
 * similar. Position 0 is a small constant, so that no vector is all zeros.
 * The similarity of long passages is low: use a lower minimum than for OpenAI.
 */
function embedText(text: string): number[] {
  const vector = new Array<number>(embeddingDimensions).fill(0);
  vector[0] = 0.1;

  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    const hash = createHash("sha256").update(word).digest().readUInt32BE(0);
    vector[1 + (hash % (embeddingDimensions - 1))] = 1;
  }

  const length = Math.hypot(...vector);

  return vector.map((value) => value / length);
}

/** A rough count of about four characters per token. */
const tokensOf = (text: string) => Math.ceil(text.length / 4);

export function createFakeProvider({
  deltas = defaultDeltas,
  embedError,
  streamError,
}: FakeProviderOptions = {}): AiProvider {
  return {
    async embed(texts, signal) {
      if (signal?.aborted) return err(abortedCode(signal), failureMessage);
      if (embedError) return err(embedError, failureMessage);

      const inputTokens = texts.reduce((sum, text) => sum + tokensOf(text), 0);

      return ok({
        vectors: texts.map(embedText),
        usage: { inputTokens, outputTokens: 0 },
      });
    },

    async *streamAnswer({ instructions, messages }, signal) {
      const sent = streamError
        ? deltas.slice(0, streamError.afterDeltas ?? 0)
        : deltas;

      for (const text of sent) {
        if (signal?.aborted) break;
        yield { type: "delta", text };
      }

      if (signal?.aborted) {
        yield { type: "failed", code: abortedCode(signal) };
      } else if (streamError) {
        yield { type: "failed", code: streamError.code };
      } else {
        const input = [instructions, ...messages.map((m) => m.content)].join(" ");

        yield {
          type: "completed",
          usage: {
            inputTokens: tokensOf(input),
            outputTokens: tokensOf(sent.join("")),
          },
        };
      }
    },
  };
}
