import { z } from "zod";

// The file itself, never "@/shared/ai", which would create a cycle (ADR 0013).
import { prices } from "@/shared/ai/prices";

/** A model with a price: without one the cost cap would not count it. */
const modelIn = <T extends object>(table: T) =>
  z.custom<keyof T & string>(
    (name) => typeof name === "string" && Object.hasOwn(table, name),
  );

export const aiSchema = z
  .object({
    AI_PROVIDER: z.enum(["openai", "fake"]).default("openai"),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_ANSWER_MODEL: modelIn(prices.answer).default("gpt-6-luna"),
    OPENAI_REASONING_EFFORT: z
      .enum(["none", "low", "medium", "high"])
      .default("none"),
    OPENAI_EMBEDDING_MODEL: modelIn(prices.embedding).default(
      "text-embedding-3-small",
    ),
  })
  .refine(
    (env) => env.AI_PROVIDER === "fake" || env.OPENAI_API_KEY !== undefined,
    { path: ["OPENAI_API_KEY"] },
  );
