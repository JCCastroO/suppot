import { z } from "zod";

export const turnstileSchema = z.object({
  /** No value turns the bot check off (ADR 0024). */
  TURNSTILE_SECRET_KEY: z.string(),
});

export const turnstileSiteKeySchema = z.object({
  /**
   * Public, and given to the browser. It is a group of its own, so that the
   * code of the page never holds the secret key (ADR 0025).
   */
  TURNSTILE_SITE_KEY: z.string(),
});
