import { join } from "node:path";
import { Worker, type WorkerOptions } from "node:worker_threads";

import { asIdentifier, logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

import { checkPdfFile, type PdfFileErrorCode } from "./check-pdf-file";
import type { PdfFailureCode, PdfPage, PdfReply } from "./pdf-reply";

export type { PdfPage };

export type PdfErrorCode =
  | PdfFileErrorCode
  | PdfFailureCode
  | "PROCESSING_TIMEOUT";

// Leaves most of the container's 1 GB to the app. Binary buffers are not
// counted (ADR 0014).
const maxHeapMegabytes = 256;

const messages: Record<PdfFailureCode | "PROCESSING_TIMEOUT", string> = {
  NOT_A_PDF: "The file could not be read as a PDF.",
  PDF_ENCRYPTED: "The PDF needs a password to open.",
  TOO_MANY_PAGES: "The document has more than 200 pages.",
  DOCUMENT_TOO_LARGE: "The document is too large to read.",
  PROCESSING_TIMEOUT: "Reading the document took too long.",
};

type Outcome = PdfReply | { type: "aborted" };

export type StartPdfWorker = (options: WorkerOptions) => Worker;

// Node runs the worker from the project folder, outside the bundle: Turbopack
// copies the entry of a `node:worker_threads` worker without building it.
// next.config.ts adds its files to the standalone output (ADR 0014).
const startPdfWorker: StartPdfWorker = (options) =>
  new Worker(
    join(
      /* turbopackIgnore: true */ process.cwd(),
      "src/features/knowledge/server/pdf-worker.ts",
    ),
    options,
  );

// The `error` event carries the message of the exception, which is never read.
function workerFailure(error: Error & { code?: unknown }): PdfReply {
  if (error.code === "ERR_WORKER_OUT_OF_MEMORY") {
    return { type: "failed", code: "DOCUMENT_TOO_LARGE", kind: error.code };
  }

  const kind = asIdentifier(error.code) ?? asIdentifier(error.name);
  return { type: "bug", kind: kind ?? "Unknown" };
}

/** Resolves with the first outcome, once the thread has exited. */
async function runWorker(
  bytes: Uint8Array,
  signal: AbortSignal,
  startWorker: StartPdfWorker,
): Promise<Outcome> {
  // The worker takes a copy, so the caller's bytes stay readable.
  const copy = new Uint8Array(bytes);
  const worker = startWorker({
    workerData: copy,
    transferList: [copy.buffer],
    resourceLimits: { maxOldGenerationSizeMb: maxHeapMegabytes },
    // Kept away from the output of the app, and discarded.
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();

  let abort = () => {};
  try {
    return await new Promise<Outcome>((resolve) => {
      abort = () => resolve({ type: "aborted" });
      signal.addEventListener("abort", abort);
      worker.on("message", resolve);
      worker.on("error", (error) => resolve(workerFailure(error)));
      worker.on("exit", () => resolve({ type: "bug", kind: "WorkerExit" }));
    });
  } finally {
    signal.removeEventListener("abort", abort);
    // Also stops a thread that is busy.
    await worker.terminate();
  }
}

const failure = (code: PdfFailureCode | "PROCESSING_TIMEOUT") =>
  err(code, messages[code]);

/**
 * The text of each page, including pages without text, read in a worker thread.
 * The caller's bytes are left untouched. `startWorker` is replaced in tests.
 */
export async function extractPdfText(
  bytes: Uint8Array,
  signal: AbortSignal,
  startWorker: StartPdfWorker = startPdfWorker,
): Promise<Result<PdfPage[], PdfErrorCode>> {
  const file = checkPdfFile(bytes);
  if (!file.ok) return file;
  if (signal.aborted) return failure("PROCESSING_TIMEOUT");

  const outcome = await runWorker(bytes, signal, startWorker);

  switch (outcome.type) {
    case "pages":
      return ok(outcome.pages);
    case "aborted":
      return failure("PROCESSING_TIMEOUT");
    case "bug":
      // The kind only, and no cause: a message can quote the document.
      throw new Error(
        `PDF worker failed: ${asIdentifier(outcome.kind) ?? "Unknown"}`,
      );
    case "failed":
      if (outcome.kind !== undefined) {
        const kind = asIdentifier(outcome.kind) ?? "Unknown";
        logger.warn({ kind }, "PDF could not be read");
      }
      return failure(outcome.code);
  }
}
