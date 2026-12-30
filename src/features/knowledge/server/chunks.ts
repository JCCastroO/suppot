// The chunks that a search reads. Only those of ready documents are visible.

import { and, asc, cosineDistance, eq, type SQL } from "drizzle-orm";

import { getDb } from "@/shared/db/client";
import { chunks, documents } from "@/shared/db/schema";

/** A chunk with its cosine distance to the question. */
export type StoredChunk = {
  chunkId: string;
  documentId: string;
  documentName: string;
  page: number;
  position: number;
  content: string;
  distance: number;
};

function selectReadyChunks(vector: number[], where?: SQL) {
  const distance = cosineDistance(chunks.embedding, vector).mapWith(Number);

  const query = getDb()
    .select({
      chunkId: chunks.id,
      documentId: chunks.documentId,
      documentName: documents.name,
      page: chunks.page,
      position: chunks.position,
      content: chunks.content,
      distance,
    })
    .from(chunks)
    .innerJoin(documents, eq(chunks.documentId, documents.id))
    .where(and(eq(documents.status, "ready"), where));

  return { query, distance };
}

/** The closest first. Equal distances go by document id, then position. */
export async function findClosestChunks(
  vector: number[],
  limit: number,
): Promise<StoredChunk[]> {
  const { query, distance } = selectReadyChunks(vector);

  return query
    .orderBy(asc(distance), asc(chunks.documentId), asc(chunks.position))
    .limit(limit);
}

export async function findChunkAt(
  documentId: string,
  position: number,
  vector: number[],
): Promise<StoredChunk | undefined> {
  const [found] = await selectReadyChunks(
    vector,
    and(eq(chunks.documentId, documentId), eq(chunks.position, position)),
  ).query;

  return found;
}
