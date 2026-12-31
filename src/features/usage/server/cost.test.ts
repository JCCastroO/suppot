import { describe, expect, it } from "vitest";

import { parseEnv } from "@/shared/config";
import { aiSchema } from "@/shared/config/ai";

import { costInMicros, type TokenCounts } from "./cost";

// The default models. Per 1M tokens, in millionths of a dollar: input 100,000,
// output 500,000 and embedding 20,000 (src/shared/ai/prices.ts).
const { OPENAI_ANSWER_MODEL, OPENAI_EMBEDDING_MODEL } = parseEnv(aiSchema, {
  AI_PROVIDER: "fake",
});
const models = {
  answer: OPENAI_ANSWER_MODEL,
  embedding: OPENAI_EMBEDDING_MODEL,
};

const cost = (tokens: TokenCounts) => costInMicros(tokens, models);

describe("the cost of a call", () => {
  it("is 0 for zero tokens", () => {
    expect(cost({ embeddingTokens: 0, inputTokens: 0, outputTokens: 0 })).toBe(
      0,
    );
    expect(cost({ embeddingTokens: 0 })).toBe(0);
  });

  it("rounds one embedding token up to 1 millionth", () => {
    expect(cost({ embeddingTokens: 1 })).toBe(1);
  });

  it("does not round an exact value", () => {
    expect(cost({ embeddingTokens: 50 })).toBe(1);
    expect(
      cost({ embeddingTokens: 100, inputTokens: 30, outputTokens: 8 }),
    ).toBe(9);
  });

  it("rounds up, and not to the nearest millionth", () => {
    expect(cost({ embeddingTokens: 51 })).toBe(2);
  });

  it("rounds the sum once, not each part", () => {
    // 0.02 + 0.1 + 0.5 = 0.62. Each part rounded up would give 3.
    expect(
      cost({ embeddingTokens: 1, inputTokens: 1, outputTokens: 1 }),
    ).toBe(1);
  });

  it("prices each kind of token with its own price", () => {
    expect(
      cost({
        embeddingTokens: 1_000_000,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBe(620_000);
  });
});
