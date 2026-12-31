// The most tokens that one answer can use (ADR 0023). No database access.

import { maxChunkTokens } from "@/features/knowledge";
import type { CostEstimate } from "@/features/usage";

import { maxQuestionLength } from "../question-limits";
import {
  buildAnswerPrompt,
  historyLimit,
  maxOutputTokens,
} from "./answer-prompt";

/** For what the API adds around the messages. */
const framingTokens = 200;

// A token covers at least one byte, so bytes are an upper bound.
const bytesOf = (text: string) => Buffer.byteLength(text);

// The limit counts UTF-16 code units, and each is at most 3 bytes of UTF-8. So
// is the character that takes the place of "<" in the prompt.
const maxQuestionBytes = 3 * maxQuestionLength;

// Excerpts and earlier answers are not known yet, and the app has no tokenizer
// for the answer model: twice their limit in tokens is a margin, not a proof.
const excerptTokens = 2 * maxChunkTokens;
const earlierAnswerTokens = 2 * maxOutputTokens;

export function estimateAnswerCost({
  question,
  isFollowUp,
  topK,
}: {
  question: string;
  isFollowUp: boolean;
  /** `RETRIEVAL_TOP_K`. */
  topK: number;
}): CostEstimate {
  const { instructions, messages } = buildAnswerPrompt({
    question,
    chunks: [],
    history: [],
  });
  const promptTokens = messages.reduce(
    (sum, { content }) => sum + bytesOf(content),
    bytesOf(instructions),
  );
  // The search can add one chunk to the K: the continuation of the best one.
  const allExcerptTokens = (topK + 1) * excerptTokens;
  const historyTokens = isFollowUp
    ? historyLimit * (maxQuestionBytes + earlierAnswerTokens)
    : 0;
  // A follow-up is searched with the previous question and a line break.
  const previousBytes = isFollowUp ? maxQuestionBytes + 1 : 0;

  return {
    embeddingTokens: bytesOf(question) + previousBytes,
    inputTokens:
      promptTokens + framingTokens + allExcerptTokens + historyTokens,
    outputTokens: maxOutputTokens,
  };
}
