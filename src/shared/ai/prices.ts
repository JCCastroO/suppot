// Imports nothing, so that src/shared/config can check model names against this
// table without an import cycle (ADR 0013).

type PriceTable = {
  /** The day the prices were checked against OpenAI's price list. */
  checkedOn: string;
  embedding: Record<string, { input: number }>;
  answer: Record<string, { input: number; output: number }>;
};

/**
 * Integers in millionths of a US dollar per 1M tokens, so that cost arithmetic
 * has no rounding errors. A model that is not listed here cannot be configured.
 */
export const prices = {
  checkedOn: "2026-12-29",
  embedding: {
    "text-embedding-3-small": { input: 20_000 },
  },
  answer: {
    "gpt-6-luna": { input: 100_000, output: 500_000 },
  },
} as const satisfies PriceTable;

export type EmbeddingModel = keyof typeof prices.embedding;
export type AnswerModel = keyof typeof prices.answer;
