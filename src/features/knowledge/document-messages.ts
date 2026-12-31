// What the admin reads for a code about a document (spec 07). The page uses it
// too, so it imports only types (ADR 0018). The status of each code is in
// src/shared/lib/errors.ts.

import type { IngestErrorCode } from "./server/ingest-document";

type DocumentErrorCode =
  | IngestErrorCode
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "INTERNAL_ERROR";

export const documentMessages = {
  INVALID_INPUT: "Choose a PDF file to upload.",
  NOT_FOUND: "This document no longer exists.",
  NOT_A_PDF: "This file isn't a PDF. Choose a PDF file.",
  DOCUMENT_TOO_LARGE:
    "This file is too large. The limit is 10 MB. Try splitting it.",
  TOO_MANY_PAGES: "The PDF has more than 200 pages. Try splitting it.",
  PDF_ENCRYPTED:
    "This PDF is password-protected. Remove the password and upload it again.",
  NO_TEXT_FOUND: "We couldn't read any text. The file may be a scan.",
  PROCESSING_BUSY:
    "Another document is being processed. Try again in a moment.",
  DOCUMENT_DELETED:
    "This document was deleted while it was processing. Upload it again if you still need it.",
  EMBEDDING_FAILED: "We couldn't process this document right now. Try again.",
  PROCESSING_TIMEOUT:
    "Processing took too long. Try again, or split the file.",
  DEMO_PAUSED:
    "The monthly budget has been reached. Uploads are available again next month.",
  INTERNAL_ERROR: "Something went wrong. Try again.",
} as const satisfies Record<DocumentErrorCode, string>;

/** The message of a code from the server, which may be one not known here. */
export function messageOfCode(code: string | null): string {
  return code && Object.hasOwn(documentMessages, code)
    ? documentMessages[code as keyof typeof documentMessages]
    : documentMessages.INTERNAL_ERROR;
}
