// The search of the chunks closest in meaning to a question (spec 05). It
// reserves no cost: the caller accounts for the returned usage (ADR 0001).

import {
  getAiProvider,
  type AiErrorCode,
  type AiProvider,
  type TokenUsage,
} from "@/shared/ai";
import { getRetrievalConfig } from "@/shared/config";
import { logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

import { findChunkAt, findClosestChunks, type StoredChunk } from "./chunks";

export type RetrievedChunk = {
  chunkId: string;
  documentName: string;
  page: number;
  content: string;
  /** 1 - cosine distance. */
  similarity: number;
};

/** `usage` is that of the embedding of the question. */
export type SearchOutput = { chunks: RetrievedChunk[]; usage: TokenUsage };

type Dependencies = { provider: AiProvider; topK: number };

const since = (start: number) => Math.round(performance.now() - start);

const toRetrieved = ({
  chunkId,
  documentName,
  page,
  content,
  distance,
}: StoredChunk): RetrievedChunk => ({
  chunkId,
  documentName,
  page,
  content,
  similarity: 1 - distance,
});

/**
 * An explanation can go on over the page break. When the best match is the last
 * chunk of its page, this is the first chunk of the next page.
 */
async function findContinuation(
  best: StoredChunk,
  vector: number[],
): Promise<StoredChunk | undefined> {
  // Positions have no gaps and pages never decrease along them.
  const next = await findChunkAt(best.documentId, best.position + 1, vector);

  // On the same page, the best match was not its last chunk. Further on, the
  // next page has no text.
  return next?.page === best.page + 1 ? next : undefined;
}

async function findWithContinuation(
  vector: number[],
  topK: number,
): Promise<StoredChunk[]> {
  const closest = await findClosestChunks(vector, topK);
  if (closest.length === 0) return closest;

  const next = await findContinuation(closest[0], vector);
  if (!next || closest.some(({ chunkId }) => chunkId === next.chunkId)) {
    return closest;
  }

  // A chunk outside the K is never closer than they are: the order holds.
  return [...closest, next];
}

/** `searchChunks` with its provider and its K, for tests. */
export async function findSimilarChunks(
  question: string,
  { provider, topK }: Dependencies,
  signal?: AbortSignal,
): Promise<Result<SearchOutput, AiErrorCode>> {
  const startedAt = performance.now();

  const embedded = await provider.embed([question], signal);
  const embedMs = since(startedAt);
  if (!embedded.ok) {
    const { code, message } = embedded.error;
    // The caller's cancellation is not a failure.
    if (!signal?.aborted) {
      logger.warn(
        { errorCode: code, durationMs: embedMs },
        "Chunk search failed",
      );
    }
    return err(code, message);
  }
  const { vectors, usage } = embedded.value;

  const found = await findWithContinuation(vectors[0], topK);

  logger.info(
    {
      chunkCount: found.length,
      inputTokens: usage.inputTokens,
      embedMs,
      durationMs: since(startedAt),
    },
    "Chunks searched",
  );

  return ok({ chunks: found.map(toRetrieved), usage });
}

/**
 * The `RETRIEVAL_TOP_K` chunks of ready documents closest in meaning to the
 * question, the closest first, plus the continuation of the best one. No
 * similarity threshold applies. A database failure is thrown. The signal cancels
 * the embedding call, not the database query (see `AiProvider` for its code).
 */
export async function searchChunks(
  question: string,
  signal?: AbortSignal,
): Promise<Result<SearchOutput, AiErrorCode>> {
  return findSimilarChunks(
    question,
    {
      provider: getAiProvider(),
      topK: getRetrievalConfig().RETRIEVAL_TOP_K,
    },
    signal,
  );
}
