import { err, ok, type Result } from "@/shared/lib/result";

import { maxPdfBytes } from "../document-limits";

const signature = Buffer.from("%PDF-", "latin1");

export type PdfFileErrorCode = "DOCUMENT_TOO_LARGE" | "NOT_A_PDF";

/** The checks of a PDF that need no parsing. The name of the file is ignored. */
export function checkPdfFile(
  bytes: Uint8Array,
): Result<void, PdfFileErrorCode> {
  if (bytes.byteLength > maxPdfBytes) {
    return err("DOCUMENT_TOO_LARGE", "The file is larger than 10 MB.");
  }
  if (!signature.equals(bytes.subarray(0, signature.length))) {
    return err("NOT_A_PDF", "The file is not a PDF.");
  }

  return ok(undefined);
}
