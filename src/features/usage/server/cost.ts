// The cost formula (spec 09). No database access.

import { prices, type AnswerModel, type EmbeddingModel } from "@/shared/ai";

/** The tokens of one operation: its embedding call and, if any, its answer. */
export type TokenCounts = {
  embeddingTokens: number;
  inputTokens?: number;
  outputTokens?: number;
};

/** In millionths of a dollar, rounded up once, after the sum. */
export function costInMicros(
  { embeddingTokens, inputTokens = 0, outputTokens = 0 }: TokenCounts,
  models: { answer: AnswerModel; embedding: EmbeddingModel },
): number {
  const answer = prices.answer[models.answer];
  const embedding = prices.embedding[models.embedding];

  // The prices are per 1M tokens, so this sum of integers is exact, and in
  // millionths of a millionth of a dollar.
  const total =
    inputTokens * answer.input +
    outputTokens * answer.output +
    embeddingTokens * embedding.input;

  return Math.ceil(total / 1_000_000);
}
