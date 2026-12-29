import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

// Reads the text of the demo PDFs without a library. It understands only what
// Chrome writes (Skia/PDF): numbered objects, Flate streams, fonts with a
// ToUnicode map and text shown with Tj. It throws on a glyph it cannot read.
// It is not a PDF parser: the app extracts text with its own library.

type PdfObject = { dictionary: string; stream: () => string };

function readObjects(file: string): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  const header = /(\d+) 0 obj\n/g;

  for (let match = header.exec(file); match; match = header.exec(file)) {
    const start = header.lastIndex;
    const end = file.indexOf("endobj", start);
    const keyword = file.indexOf("stream\n", start);
    const hasStream = keyword !== -1 && keyword < end;
    const dictionary = file.slice(start, hasStream ? keyword : end);
    const length = Number(dictionary.match(/\/Length (\d+)/)?.[1] ?? 0);
    const data = keyword + "stream\n".length;

    objects.set(Number(match[1]), {
      dictionary,
      stream: () =>
        inflateSync(
          Buffer.from(file.slice(data, data + length), "latin1"),
        ).toString("latin1"),
    });
    // Skips the binary data, which may look like the start of an object.
    header.lastIndex = hasStream ? data + length : end;
  }

  return objects;
}

function get(objects: Map<number, PdfObject>, id: string | undefined) {
  const object = objects.get(Number(id));
  if (!object) throw new Error(`PDF object ${id} not found`);
  return object;
}

// The ids of the references that follow a key, such as "/Kids [2 0 R 7 0 R]".
function references(dictionary: string, key: string): string[] {
  const value = dictionary.match(
    new RegExp(`/${key}\\s*(\\[[^\\]]*\\]|\\d+ 0 R)`),
  )?.[1];
  return [...(value ?? "").matchAll(/(\d+) 0 R/g)].map((match) => match[1]);
}

function pagesBelow(
  objects: Map<number, PdfObject>,
  id: string,
): PdfObject[] {
  const node = get(objects, id);
  if (!/\/Type \/Pages\b/.test(node.dictionary)) return [node];
  return references(node.dictionary, "Kids").flatMap((kid) =>
    pagesBelow(objects, kid),
  );
}

const fromUtf16 = (hex: string) =>
  String.fromCharCode(
    ...(hex.match(/.{4}/g) ?? []).map((unit) => parseInt(unit, 16)),
  );

type Font = {
  // Hex digits for each glyph: 4 for a two-byte code space, 2 for one byte.
  digits: number;
  glyphs: Map<number, string>;
};

// The ToUnicode map of a font gives the text of each glyph code.
function readFont(cmap: string): Font {
  const range = cmap.match(/begincodespacerange\s*<(\w+)>/)?.[1];
  if (!range) throw new Error("ToUnicode map without a code space");
  const glyphs = new Map<number, string>();

  for (const [, block] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, code, text] of block.matchAll(/<(\w+)>\s*<(\w+)>/g)) {
      glyphs.set(parseInt(code, 16), fromUtf16(text));
    }
  }
  for (const [, block] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, from, to, first] of block.matchAll(
      /<(\w+)>\s*<(\w+)>\s*<(\w+)>/g,
    )) {
      const start = parseInt(from, 16);
      for (let code = start; code <= parseInt(to, 16); code++) {
        glyphs.set(
          code,
          String.fromCharCode(parseInt(first, 16) + code - start),
        );
      }
    }
  }

  return { digits: range.length, glyphs };
}

function pageLines(
  objects: Map<number, PdfObject>,
  page: PdfObject,
): string[] {
  const fonts = new Map(
    [...page.dictionary.matchAll(/\/(F\d+) (\d+) 0 R/g)].map(
      ([, name, id]) => {
        const [toUnicode] = references(get(objects, id).dictionary, "ToUnicode");
        return [name, readFont(get(objects, toUnicode).stream())];
      },
    ),
  );
  const content = references(page.dictionary, "Contents")
    .map((id) => get(objects, id).stream())
    .join("\n");

  const lines: string[] = [];
  let current: Font | undefined;
  let y = 0;
  let lineY: number | undefined;
  let newBlock = false;

  // The operators that choose a font, move the text position or show text.
  const operator =
    /\/(F\d+) [\d.]+ Tf|(?:-?[\d.]+ ){5}(-?[\d.]+) Tm|-?[\d.]+ (-?[\d.]+) Td|<(\w+)> Tj/g;

  for (const [, font, matrixY, moveY, shown] of content.matchAll(operator)) {
    if (font) {
      current = fonts.get(font);
    } else if (matrixY) {
      y = Number(matrixY);
      newBlock = true;
    } else if (moveY) {
      // The text matrix of Chrome flips the y axis.
      y -= Number(moveY);
    } else {
      if (!current) throw new Error("Text shown without a font");
      const { digits, glyphs } = current;
      const text = (shown.match(new RegExp(`.{${digits}}`, "g")) ?? [])
        .map((code) => {
          const character = glyphs.get(parseInt(code, 16));
          if (character === undefined) {
            throw new Error(`Glyph ${code} has no Unicode text`);
          }
          return character;
        })
        .join("");

      if (lineY === undefined || Math.abs(y - lineY) > 2) {
        lines.push(text);
      } else {
        // A new block on the same line is another cell of a table row.
        lines[lines.length - 1] += newBlock ? ` ${text}` : text;
      }
      lineY = y;
      newBlock = false;
    }
  }

  return lines.map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** The lines of each page, in the order in which the file draws them. */
export function readPdfPages(path: URL): string[][] {
  const file = readFileSync(path).toString("latin1");
  const objects = readObjects(file);
  const root = file.match(/\/Root (\d+) 0 R/)?.[1];
  const [pageTree] = references(get(objects, root).dictionary, "Pages");

  return pagesBelow(objects, pageTree).map((page) => pageLines(objects, page));
}
