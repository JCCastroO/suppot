// The only file that uses the PDF library (ADR 0014). The PDF is untrusted.
// Loaded by the worker: see pdf-worker.ts for the rules of its imports.

import { setImmediate as nextTurn } from "node:timers/promises";
import { getDocumentProxy, getResolvedPDFJS } from "unpdf";

import { groupPdfLines, type PdfTextItem } from "./group-pdf-lines.ts";
import { libraryFailure, type PdfPage, type PdfReply } from "./pdf-reply.ts";

const maxPages = 200;
const maxTextLength = 2_000_000;

const parserOptions = {
  // Warnings too: the worker captures them to detect lost text.
  verbosity: 1,
  // Throw on a broken page instead of returning what could be read of it.
  stopAtErrors: true,
  // Generates no WebAssembly from the functions of the document. PDF.js no
  // longer evaluates generated JavaScript.
  useWasm: false,
};

// Marks what the library threw, so that a bug of ours is not reported as a
// broken file.
class PdfLibraryError extends Error {}

async function fromLibrary<T>(call: () => T): Promise<Awaited<T>> {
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
  const reader = await fromLibrary(() => page.streamTextContent().getReader());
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
  await fromLibrary(() => page.cleanup());

  return { items, length };
}

async function readDocument(document: Document): Promise<PdfReply> {
  if (document.numPages > maxPages) {
    return { type: "failed", code: "TOO_MANY_PAGES" };
  }

  const pages: PdfPage[] = [];
  let remaining = maxTextLength;

  for (let number = 1; number <= document.numPages; number++) {
    // Lets the event loop run, so that a rejection surfaces early.
    await nextTurn();

    const text = await readItems(document, number, remaining);
    if (!text) return { type: "failed", code: "DOCUMENT_TOO_LARGE" };

    remaining -= text.length;
    pages.push({ page: number, paragraphs: groupPdfLines(text.items) });
  }

  return { type: "pages", pages };
}

/**
 * The text of each page, including pages without text. PDF.js takes ownership
 * of the bytes. Throws only for a fault that is not the document's.
 */
export async function readPdfPages(bytes: Uint8Array): Promise<PdfReply> {
  // A failure to load the library is not a fault of the document.
  await getResolvedPDFJS();
  let document: Document | undefined;

  try {
    document = await fromLibrary(() => getDocumentProxy(bytes, parserOptions));

    return await readDocument(document);
  } catch (error) {
    if (!(error instanceof PdfLibraryError)) throw error;

    return libraryFailure(error.cause);
  } finally {
    // A failure to release must not replace the outcome. The thread ends next.
    await document?.loadingTask.destroy().catch(() => {});
  }
}
