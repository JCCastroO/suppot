// Turns the extracted pages of a document into the chunks that are embedded. A
// chunk never spans two pages, so that every citation is exact.

import { err, ok, type Result } from "@/shared/lib/result";

import { cleanPages } from "./clean-pages";
import { countTokens } from "./count-tokens";
import type { PdfPage } from "./pdf-reply";
import { splitPage } from "./split-page";

export type Chunk = {
  page: number;
  /** From 0 across the document. Pages never decrease along it. */
  position: number;
  content: string;
  tokenCount: number;
};

/** `tokenCount` is the total of the chunks, overlaps included. */
export type ChunkedDocument = { chunks: Chunk[]; tokenCount: number };

/** `pages` are in the order of the document, as extraction returns them. */
export function chunkPages(
  pages: PdfPage[],
): Result<ChunkedDocument, "NO_TEXT_FOUND"> {
  const chunks: Chunk[] = [];
  let tokenCount = 0;

  for (const { page, paragraphs } of cleanPages(pages)) {
    const text = paragraphs.map((lines) => lines.join("\n")).join("\n\n");

    for (const { start, end } of splitPage(text)) {
      const content = text.slice(start, end);
      const tokens = countTokens(content);

      chunks.push({ page, position: chunks.length, content, tokenCount: tokens });
      tokenCount += tokens;
    }
  }

  if (chunks.length === 0) {
    return err("NO_TEXT_FOUND", "No text was found in the document.");
  }
  return ok({ chunks, tokenCount });
}
