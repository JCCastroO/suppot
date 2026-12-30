import { z } from "zod";

export const sessionSchema = z.object({
  /** Also the source of other keys (ADR 0004), so it is a group of its own. */
  SESSION_SECRET: z.string().min(32),
});
