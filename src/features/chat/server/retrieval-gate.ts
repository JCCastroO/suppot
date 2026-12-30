import type { RetrievedChunk } from "@/features/knowledge";

/**
 * Whether the documents are close enough to the question to ask the model. Only
 * the best match counts, which is the first chunk: when it passes, the others
 * are used too, however low. When it does not, the outcome is `not_found`.
 */
export function passesRetrievalGate(
  chunks: Pick<RetrievedChunk, "similarity">[],
  minSimilarity: number,
): boolean {
  return chunks.length > 0 && chunks[0].similarity >= minSimilarity;
}
