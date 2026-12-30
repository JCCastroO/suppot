// The rows of documents. A document in processing is the lock that allows one
// import at a time, and it expires after 10 minutes (ADR 0003).

import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/shared/db/client";
import { chunks, documents } from "@/shared/db/schema";
import { err, ok, type Result } from "@/shared/lib/result";

import type { Chunk } from "./chunk-pages";

export type EmbeddedChunk = Pick<Chunk, "page" | "position" | "content"> & {
  embedding: number[];
};

export type DocumentSummary = Pick<
  typeof documents.$inferSelect,
  "id" | "name" | "status" | "pageCount" | "errorCode" | "createdAt"
>;

const summaryColumns = {
  id: documents.id,
  name: documents.name,
  status: documents.status,
  pageCount: documents.pageCount,
  errorCode: documents.errorCode,
  createdAt: documents.createdAt,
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
): Promise<Result<DocumentSummary, "NOT_PROCESSING">> {
  return getDb().transaction(async (tx) => {
    // First, because it locks the row: an expiry or a delete waits.
    const updated = await tx
      .update(documents)
      .set({ status: "ready", pageCount })
      .where(isProcessing(id))
      .returning(summaryColumns);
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

    return ok(updated[0]);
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

/** Whether the row is still there, whatever its status. */
export async function documentExists(id: string): Promise<boolean> {
  const found = await getDb()
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.id, id));

  return found.length > 0;
}

/** All documents, newest first. */
export async function listDocuments(): Promise<DocumentSummary[]> {
  await expireStaleDocuments();

  return getDb()
    .select(summaryColumns)
    .from(documents)
    .orderBy(desc(documents.createdAt), asc(documents.id));
}

/** Its chunks go with it. Message sources stay, without their chunk. */
export async function deleteDocument(
  id: string,
): Promise<Result<void, "NOT_FOUND">> {
  // The database rejects a comparison with text that is not a UUID.
  if (z.uuid().safeParse(id).success) {
    const deleted = await getDb()
      .delete(documents)
      .where(eq(documents.id, id))
      .returning({ id: documents.id });
    if (deleted.length > 0) return ok(undefined);
  }

  return err("NOT_FOUND", "The document was not found.");
}
