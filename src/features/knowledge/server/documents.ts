// The rows of documents. A document in processing is the lock that allows one
// import at a time, and it expires after 10 minutes (ADR 0003).

import { and, eq, sql } from "drizzle-orm";

import { getDb } from "@/shared/db/client";
import { chunks, documents } from "@/shared/db/schema";
import { err, ok, type Result } from "@/shared/lib/result";

import type { Chunk } from "./chunk-pages";

export type EmbeddedChunk = Pick<Chunk, "page" | "position" | "content"> & {
  embedding: number[];
};

const chunksPerInsert = 100;

const isProcessing = (id: string) =>
  and(eq(documents.id, id), eq(documents.status, "processing"));

const notProcessing = () =>
  err("NOT_PROCESSING", "The document is no longer being processed.");

// One statement, by the database's clock: the app's may differ.
async function expireStaleDocuments(): Promise<void> {
  await getDb()
    .update(documents)
    .set({ status: "failed", errorCode: "PROCESSING_TIMEOUT" })
    .where(
      and(
        eq(documents.status, "processing"),
        sql`${documents.createdAt} < now() - interval '10 minutes'`,
      ),
    );
}

// Drizzle wraps the driver's error.
function isLockViolation(error: unknown): boolean {
  const { cause } = error as {
    cause?: { code?: unknown; constraint?: unknown };
  };

  return (
    cause?.code === "23505" && cause.constraint === "documents_one_processing"
  );
}

/** Takes the lock, and returns the id of the new document. */
export async function startDocument(
  name: string,
): Promise<Result<string, "PROCESSING_BUSY">> {
  await expireStaleDocuments();

  try {
    const [{ id }] = await getDb()
      .insert(documents)
      .values({ name, status: "processing" })
      .returning({ id: documents.id });
    return ok(id);
  } catch (error) {
    if (!isLockViolation(error)) throw error;
    return err("PROCESSING_BUSY", "Another document is being processed.");
  }
}

/** Stores all the chunks and the `ready` status, or nothing. */
export async function saveReadyDocument(
  id: string,
  { pageCount, chunks: saved }: { pageCount: number; chunks: EmbeddedChunk[] },
): Promise<Result<void, "NOT_PROCESSING">> {
  return getDb().transaction(async (tx) => {
    // First, because it locks the row: an expiry or a delete waits.
    const updated = await tx
      .update(documents)
      .set({ status: "ready", pageCount })
      .where(isProcessing(id))
      .returning({ id: documents.id });
    if (updated.length === 0) return notProcessing();

    for (let from = 0; from < saved.length; from += chunksPerInsert) {
      await tx.insert(chunks).values(
        saved
          .slice(from, from + chunksPerInsert)
          .map(({ page, position, content, embedding }) => ({
            documentId: id,
            page,
            position,
            content,
            embedding,
          })),
      );
    }

    return ok(undefined);
  });
}

export async function failDocument(
  id: string,
  errorCode: string,
): Promise<Result<void, "NOT_PROCESSING">> {
  const updated = await getDb()
    .update(documents)
    .set({ status: "failed", errorCode })
    .where(isProcessing(id))
    .returning({ id: documents.id });

  return updated.length === 0 ? notProcessing() : ok(undefined);
}
