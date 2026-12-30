import { z } from "zod";

export const retrievalSchema = z.object({
  /** How many chunks a search returns, before any continuation. */
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
  /**
   * The similarity that the best chunk needs for an answer (spec 08). The
   * default is a placeholder until spec 11. Blank text is refused first,
   * because it would be read as 0.
   */
  RETRIEVAL_MIN_SIMILARITY: z
    .string()
    .regex(/\S/)
    .transform(Number)
    .pipe(z.number().min(0).max(1))
    .default(0.3),
});
