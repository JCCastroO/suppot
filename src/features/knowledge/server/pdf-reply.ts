// What the worker thread sends to the main thread. It holds no message of an
// exception or warning, which can quote the document.
// Loaded by the worker: see pdf-worker.ts for the rules of its imports.

export type PdfPage = { page: number; paragraphs: string[][] };

export type PdfFailureCode =
  | "NOT_A_PDF"
  | "PDF_ENCRYPTED"
  | "TOO_MANY_PAGES"
  | "DOCUMENT_TOO_LARGE";

export type PdfReply =
  | { type: "pages"; pages: PdfPage[] }
  | { type: "failed"; code: PdfFailureCode; kind?: string }
  /** Our code threw. Not a fault of the document. */
  | { type: "bug"; kind: string };

export const nameOf = (error: unknown): string =>
  (error as Error | undefined)?.name ?? "Unknown";

/** The reply for an exception or rejection of the PDF library. */
export function libraryFailure(error: unknown): PdfReply {
  const kind = nameOf(error);
  const code = kind === "PasswordException" ? "PDF_ENCRYPTED" : "NOT_A_PDF";

  return { type: "failed", code, kind };
}
