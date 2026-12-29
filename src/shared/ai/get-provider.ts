import { getAiConfig } from "@/shared/config";
import { logger } from "@/shared/lib/logger";

import { createFakeProvider } from "./fake-provider";
import { createOpenAiProvider } from "./openai-provider";
import type { AiProvider } from "./provider";

// On globalThis, as the database pool: a production build may hold more than one
// copy of this module, and the fake is reported once per process.
const globalForAi = globalThis as typeof globalThis & {
  suppotAiProvider?: AiProvider;
};

/**
 * The configured provider. Call it when it is used, never at module level:
 * the first call reads the configuration.
 */
export function getAiProvider(): AiProvider {
  return (globalForAi.suppotAiProvider ??= createProvider());
}

function createProvider(): AiProvider {
  const config = getAiConfig();

  if (config.AI_PROVIDER === "fake") {
    logger.warn("Using the fake AI provider: its output is not real");
    return createFakeProvider();
  }

  return createOpenAiProvider({
    // The configuration requires the key for this provider.
    apiKey: config.OPENAI_API_KEY!,
    models: {
      embedding: config.OPENAI_EMBEDDING_MODEL,
      answer: config.OPENAI_ANSWER_MODEL,
    },
    reasoningEffort: config.OPENAI_REASONING_EFFORT,
  });
}
