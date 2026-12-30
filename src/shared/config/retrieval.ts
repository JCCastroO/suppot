import { z } from "zod";

export const retrievalSchema = z.object({
  /** How many chunks a search returns, before any continuation. */
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
});
