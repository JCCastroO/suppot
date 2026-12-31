// The import of one PDF, from its bytes to its saved chunks (spec 05). The row
// in processing is the lock, so parsing never runs twice at once (ADR 0003).

import { setTimeout as nextTimers } from "node:timers/promises";

import { reserveCost, settleUsage } from "@/features/usage";
import { getAiProvider, type AiProvider } from "@/shared/ai";
import { logger } from "@/shared/lib/logger";
import { err, type Result } from "@/shared/lib/result";

import { checkPdfFile } from "./check-pdf-file";
import { chunkPages } from "./chunk-pages";
import { cleanDocumentName } from "./clean-document-name";
import {
  documentExists,
  failDocument,
  saveReadyDocument,
  startDocument,
  type DocumentSummary,
} from "./documents";
import { extractPdfText, type PdfErrorCode } from "./extract-pdf-text";

export type IngestErrorCode =
  | PdfErrorCode
  | "NO_TEXT_FOUND"
  | "PROCESSING_BUSY"
  | "EMBEDDING_FAILED"
  | "DOCUMENT_DELETED"
  | "DEMO_PAUSED";

export type IngestInput = { name: string; bytes: Uint8Array };

type Dependencies = { provider: AiProvider; signal: AbortSignal };

/** What is logged about an import, filled in as it goes. Never any text. */
type Stats = {
  pageCount?: number;
  chunkCount?: number;
  tokenCount?: number;
  inputTokens?: number;
  extractMs?: number;
  embedMs?: number;
  providerCode?: string;
};

// Below the 240-second request limit, so that a live import cannot reach the
// 10 minutes after which its row expires (ADR 0003).
const deadlineMs = 200_000;

const since = (start: number) => Math.round(performance.now() - start);

const timeout = {
  code: "PROCESSING_TIMEOUT",
  message: "Importing the document took too long.",
} as const;
const deletion = {
  code: "DOCUMENT_DELETED",
  message: "The document was deleted during its import.",
} as const;

const timedOut = () => err(timeout.code, timeout.message);

// The row left processing under the import: it expired, or it was deleted.
async function lostDocument(id: string) {
  return (await documentExists(id)) ? timeout : deletion;
}

/** The steps that follow the creation of the row. */
async function readAndSave(
  id: string,
  bytes: Uint8Array,
  { provider, signal }: Dependencies,
  stats: Stats,
): Promise<Result<DocumentSummary, IngestErrorCode | "NOT_PROCESSING">> {
  let start = performance.now();
  const pages = await extractPdfText(bytes, signal);
  stats.extractMs = since(start);
  if (!pages.ok) return pages;
  stats.pageCount = pages.value.length;

  const chunked = chunkPages(pages.value);
  if (!chunked.ok) return chunked;
  const { chunks, tokenCount } = chunked.value;
  stats.chunkCount = chunks.length;
  stats.tokenCount = tokenCount;

  // Twice the count: a margin for repeated batches and for the rougher count of
  // the fake provider (ADR 0023). At the cap, no call is made.
  const reserved = await reserveCost({ embeddingTokens: 2 * tokenCount });
  if (!reserved.ok) return reserved;

  // No transaction is open around this call.
  start = performance.now();
  const embedded = await provider.embed(
    chunks.map((chunk) => chunk.content),
    signal,
  );
  stats.embedMs = since(start);
  if (!embedded.ok) {
    stats.providerCode = embedded.error.code;
    // The signal first: an aborted call has no code of its own (ADR 0013).
    if (signal.aborted || embedded.error.code === "TIMEOUT") return timedOut();
    return err("EMBEDDING_FAILED", "The document could not be indexed.");
  }
  const { vectors, usage } = embedded.value;
  stats.inputTokens = usage.inputTokens;
  // Before anything that can stop the import: the call is already billed. A
  // failed call keeps its reservation, because its usage is unknown.
  await settleUsage(reserved.value, { embeddingTokens: usage.inputTokens });

  // Lets a deadline that is already due fire: chunking does not yield.
  await nextTimers(0);
  if (signal.aborted) return timedOut();

  return saveReadyDocument(id, {
    pageCount: pages.value.length,
    chunks: chunks.map(({ page, position, content }, index) => ({
      page,
      position,
      content,
      embedding: vectors[index],
    })),
  });
}

/** `ingestDocument` with its provider and its deadline, for tests. */
export async function importDocument(
  { name, bytes }: IngestInput,
  dependencies: Dependencies,
): Promise<Result<DocumentSummary, IngestErrorCode>> {
  const startedAt = performance.now();
  const refused = <E extends IngestErrorCode>(error: {
    code: E;
    message: string;
  }) => {
    logger.warn({ errorCode: error.code }, "Document import refused");
    return err(error.code, error.message);
  };

  const file = checkPdfFile(bytes);
  if (!file.ok) return refused(file.error);
  const started = await startDocument(cleanDocumentName(name));
  if (!started.ok) return refused(started.error);

  const documentId = started.value;
  const stats: Stats = {};
  const fields = (errorCode?: string) => ({
    documentId,
    ...stats,
    durationMs: since(startedAt),
    errorCode,
  });
  const failed = (error: { code: IngestErrorCode; message: string }) => {
    logger.warn(fields(error.code), "Document import failed");
    return err(error.code, error.message);
  };

  try {
    const result = await readAndSave(documentId, bytes, dependencies, stats);
    if (result.ok) {
      logger.info(fields(), "Document imported");
      return result;
    }

    const { code, message } = result.error;
    if (code !== "NOT_PROCESSING") {
      const marked = await failDocument(documentId, code);
      if (marked.ok) return failed({ code, message });
    }
    return failed(await lostDocument(documentId));
  } catch (error) {
    // The original exception is the one thrown, whatever happens here.
    await failDocument(documentId, "INTERNAL_ERROR").catch((failure) => {
      logger.error(
        { documentId, err: failure },
        "The document could not be marked as failed",
      );
    });
    logger.error(fields("INTERNAL_ERROR"), "Document import failed");
    throw error;
  }
}

/**
 * Imports a PDF as a new document, also when the same file was imported before.
 * An unexpected failure is thrown, with the document marked as failed.
 * The import stops after 200 seconds, or earlier at the signal of the caller.
 */
export async function ingestDocument(
  input: IngestInput,
  signal?: AbortSignal,
): Promise<Result<DocumentSummary, IngestErrorCode>> {
  // An invalid AI configuration throws here, before a row is created.
  const provider = getAiProvider();
  const deadline = AbortSignal.timeout(deadlineMs);

  return importDocument(input, {
    provider,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
}
