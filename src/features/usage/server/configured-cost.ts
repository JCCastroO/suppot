import { getAiConfig } from "@/shared/config";

import { costInMicros, type TokenCounts } from "./cost";

/** The cost with the prices of the configured models. */
export function configuredCostInMicros(tokens: TokenCounts): number {
  const { OPENAI_ANSWER_MODEL, OPENAI_EMBEDDING_MODEL } = getAiConfig();

  return costInMicros(tokens, {
    answer: OPENAI_ANSWER_MODEL,
    embedding: OPENAI_EMBEDDING_MODEL,
  });
}
