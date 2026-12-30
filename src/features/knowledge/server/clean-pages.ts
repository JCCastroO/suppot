// What is removed from the extracted text before it is chunked.

import type { PdfPage } from "./pdf-reply";

// The lines at the top and at the bottom of a page where headers and footers are.
const edgeLines = 2;

/** Without NUL characters, which PostgreSQL cannot store, and extra spaces. */
function cleanLine(line: string): string {
  return line.replaceAll("\0", "").replace(/\s+/g, " ").trim();
}

// Equal for lines that differ only in digits, such as numbered footers.
function repetitionKey(line: string): string {
  return line.replace(/\p{Nd}+/gu, "").replace(/\s+/g, " ").trim();
}

function isAtEdge(index: number, count: number): boolean {
  return index < edgeLines || index >= count - edgeLines;
}

/**
 * The keys of the edge lines found on more than half of the pages with text, and
 * on at least 2 pages.
 */
function repeatedKeys(pages: string[][]): Set<string> {
  const pagesWithKey = new Map<string, number>();
  let pagesWithText = 0;

  for (const lines of pages) {
    if (lines.length === 0) continue;
    pagesWithText++;

    const keys = new Set(
      lines
        .filter((_, index) => isAtEdge(index, lines.length))
        .map(repetitionKey),
    );
    for (const key of keys) {
      pagesWithKey.set(key, (pagesWithKey.get(key) ?? 0) + 1);
    }
  }

  return new Set(
    [...pagesWithKey]
      .filter(([, count]) => count >= 2 && count > pagesWithText / 2)
      .map(([key]) => key),
  );
}

/**
 * The pages without NUL characters, empty lines, and repeated headers and
 * footers. A page can end up without paragraphs.
 */
export function cleanPages(pages: PdfPage[]): PdfPage[] {
  const cleaned = pages.map(({ page, paragraphs }) => ({
    page,
    paragraphs: paragraphs.map((lines) => lines.map(cleanLine).filter(Boolean)),
  }));
  const repeated = repeatedKeys(
    cleaned.map(({ paragraphs }) => paragraphs.flat()),
  );

  return cleaned.map(({ page, paragraphs }) => {
    const count = paragraphs.flat().length;
    let index = 0;

    return {
      page,
      paragraphs: paragraphs
        .map((lines) =>
          lines.filter((line) => {
            const atEdge = isAtEdge(index++, count);
            return !atEdge || !repeated.has(repetitionKey(line));
          }),
        )
        .filter((lines) => lines.length > 0),
    };
  });
}
