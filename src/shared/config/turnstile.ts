import { z } from "zod";

export const turnstileSchema = z.object({
  /** No value turns the bot check off (ADR 0024). */
  TURNSTILE_SECRET_KEY: z.string(),
});
