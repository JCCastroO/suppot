// Builds plain PDFs for tests: one Helvetica font and one content stream for
// each page. Only Latin-1 text.

/** The lines of a page, or a content stream written by hand. */
export type PageSpec = string[] | { content: string; filter?: "FlateDecode" };

const escaped = (text: string) => text.replace(/[\\()]/g, "\\$&");

// Lines 14 points apart from the top. An empty line leaves a paragraph gap.
function contentOf(lines: string[]): string {
  return lines
    .map((line, index) =>
      line === ""
        ? ""
        : `BT /F1 12 Tf 72 ${720 - index * 14} Td (${escaped(line)}) Tj ET\n`,
    )
    .join("");
}

const helvetica =
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

/** `font` replaces the dictionary of the one font, `/F1`. */
export function buildPdf(
  pages: PageSpec[],
  { font = helvetica }: { font?: string } = {},
): Uint8Array {
  // Objects 1 to 3 are the catalog, the page tree and the font. Each page is
  // then a page object followed by its content stream.
  const pageId = (index: number) => 4 + index * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages
      .map((_, index) => `${pageId(index)} 0 R`)
      .join(" ")}] >>`,
    font,
  ];

  pages.forEach((page, index) => {
    const { content, filter } = Array.isArray(page)
      ? { content: contentOf(page), filter: undefined }
      : page;

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId(index) + 1} 0 R >>`,
      `<< /Length ${content.length}${filter ? ` /Filter /${filter}` : ""} >>\nstream\n${content}\nendstream`,
    );
  });

  let file = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  file += offsets.map((offset) => `${offset} 00000 n \n`).join("");
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  return new Uint8Array(Buffer.from(file, "latin1"));
}
