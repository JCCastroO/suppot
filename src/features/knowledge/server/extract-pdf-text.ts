import { setImmediate as nextTurn } from "node:timers/promises";
import { getDocumentProxy, getResolvedPDFJS } from "unpdf";

import { asIdentifier, logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

import { checkPdfFile, type PdfFileErrorCode } from "./check-pdf-file";
import { groupPdfLines, type PdfTextItem } from "./group-pdf-lines";

// The only file that uses the PDF library (ADR 0014). The PDF is untrusted.

const maxPages = 200;
const maxTextLength = 2_000_000;

export type PdfPage = { page: number; paragraphs: string[][] };

export type PdfErrorCode =
  | PdfFileErrorCode
  | "TOO_MANY_PAGES"
  | "PDF_ENCRYPTED"
  | "PROCESSING_TIMEOUT";

const parserOptions = {
  // Errors only: warnings of PDF.js can quote the document.
  verbosity: 0,
  // Throw on a broken page instead of returning what could be read of it.
  stopAtErrors: true,
  // Generates no WebAssembly from the functions of the document. PDF.js no
  // longer evaluates generated JavaScript.
  useWasm: false,
};

// Marks what the library threw, so that a bug of ours is not reported as a
// broken file.
class PdfLibraryError extends Error {}

async function fromLibrary<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    throw new PdfLibraryError("PDF library error", { cause });
  }
}

type Document = Awaited<ReturnType<typeof getDocumentProxy>>;

/**
 * The text items of a page, or undefined once they pass `limit` characters.
 * Read as a stream, so that a huge page is abandoned early.
 */
async function readItems(
  document: Document,
  pageNumber: number,
  limit: number,
): Promise<{ items: PdfTextItem[]; length: number } | undefined> {
  const page = await fromLibrary(() => document.getPage(pageNumber));
  const reader = page.streamTextContent().getReader();
  const items: PdfTextItem[] = [];
  let length = 0;

  for (;;) {
    const { done, value } = await fromLibrary(() => reader.read());
    if (done) break;

    for (const item of value.items as PdfTextItem[]) {
      length += item.str.length;
      items.push(item);
    }
    if (length > limit) {
      // PDF.js requires an Error as the reason.
      await fromLibrary(() => reader.cancel(new Error("Text limit reached")));
      return undefined;
    }
  }
  page.cleanup();

  return { items, length };
}

const tooMuchText = () =>
  err("DOCUMENT_TOO_LARGE", "The document has too much text.");
const timedOut = () =>
  err("PROCESSING_TIMEOUT", "Reading the document took too long.");

async function readPages(
  document: Document,
  signal: AbortSignal,
): Promise<Result<PdfPage[], PdfErrorCode>> {
  if (document.numPages > maxPages) {
    return err("TOO_MANY_PAGES", "The document has more than 200 pages.");
  }

  const pages: PdfPage[] = [];
  let remaining = maxTextLength;

  for (let number = 1; number <= document.numPages; number++) {
    // Timers, such as the one of a deadline, run only between turns.
    await nextTurn();
    if (signal.aborted) return timedOut();

    const text = await readItems(document, number, remaining);
    if (!text) return tooMuchText();

    remaining -= text.length;
    pages.push({ page: number, paragraphs: groupPdfLines(text.items) });
  }
  await nextTurn();

  return signal.aborted ? timedOut() : ok(pages);
}

/**
 * The text of each page, including pages without text. A page that PDF.js
 * cannot read fails the document. The caller's bytes are left untouched.
 */
export async function extractPdfText(
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<Result<PdfPage[], PdfErrorCode>> {
  const file = checkPdfFile(bytes);
  if (!file.ok) return file;
  if (signal.aborted) return timedOut();

  // A failure to load the library is not a fault of the document.
  await getResolvedPDFJS();
  let document: Document | undefined;

  try {
    // PDF.js takes ownership of the buffer it is given.
    const copy = new Uint8Array(bytes);
    document = await fromLibrary(() => getDocumentProxy(copy, parserOptions));

    return await readPages(document, signal);
  } catch (error) {
    if (!(error instanceof PdfLibraryError)) throw error;

    const kind = asIdentifier((error.cause as Error | undefined)?.name);
    logger.warn({ kind: kind ?? "Unknown" }, "PDF could not be read");

    return kind === "PasswordException"
      ? err("PDF_ENCRYPTED", "The PDF needs a password to open.")
      : err("NOT_A_PDF", "The file could not be read as a PDF.");
  } finally {
    await document?.loadingTask.destroy();
  }
}
