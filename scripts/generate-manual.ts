// Writes a synthetic PDF manual of 200 dense pages, to measure an import against
// the request time limit (spec 07). The same file on every run, on one version
// of Node.js. Run it with `npm run manual:generate -- <file.pdf>`.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

// The page limit of spec 05.
const pageCount = 200;
// Letter paper with 9-point Helvetica: about 700 words on a page.
const lineLength = 105;
const linesPerPage = 62;
const leading = 11;

const words = (
  "the a to of and in is for on with when before after until each this that " +
  "device unit panel cover filter pump valve motor sensor cable battery " +
  "adapter switch button display menu setting mode cycle program timer " +
  "temperature pressure level speed flow water air power current voltage " +
  "signal network connection update version software firmware warning error " +
  "code message light indicator sound alarm cleaning maintenance inspection " +
  "installation operation storage transport disposal safety instruction " +
  "procedure step section chapter table figure model serial number label " +
  "warranty service technician operator user manufacturer supplier part " +
  "screw bracket seal gasket hose nozzle drain tank tray drawer door handle " +
  "hinge wheel base frame housing surface edge side rear front upper lower " +
  "open close remove replace install check press hold release turn rotate " +
  "lift lower insert connect disconnect tighten loosen wipe rinse dry empty " +
  "fill start stop restart reset select confirm cancel adjust measure record " +
  "report contact follow read keep avoid allow wait repeat make sure do not " +
  "must should can may will always never only also carefully firmly slowly " +
  "completely correctly immediately regularly damaged blocked loose worn " +
  "clean dry hot cold sharp heavy available required recommended optional " +
  "automatic manual electrical mechanical internal external original"
).split(" ");

// A seeded generator (mulberry32), so that no run differs from another.
let state = 68;
function random(): number {
  state = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
}

const between = (from: number, to: number) =>
  from + Math.floor(random() * (to - from + 1));
const word = () => words[between(0, words.length - 1)];
const capitalised = (text: string) => text[0].toUpperCase() + text.slice(1);

function sentence(): string {
  const parts = Array.from({ length: between(8, 22) }, word);
  // Figures and part codes, as manuals have them.
  if (random() < 0.25) parts.push(`${between(2, 480)} mm`);
  if (random() < 0.1) parts.push(`(part ${word()[0].toUpperCase()}-${between(100, 999)})`);

  return `${capitalised(parts.join(" "))}.`;
}

function wrap(text: string): string[] {
  const lines = [""];

  for (const next of text.split(" ")) {
    const line = lines[lines.length - 1];
    if (!line) lines[lines.length - 1] = next;
    else if (line.length + 1 + next.length <= lineLength) {
      lines[lines.length - 1] = `${line} ${next}`;
    } else lines.push(next);
  }

  return lines;
}

/** Headings and paragraphs, with an empty line between them. */
function bodyLines(page: number): string[] {
  const lines: string[] = [];

  for (let section = 1; lines.length < linesPerPage; section++) {
    lines.push(`${page}.${section} ${capitalised(word())} ${word()} ${word()}`, "");
    const sentences = Array.from({ length: between(4, 8) }, sentence);
    lines.push(...wrap(sentences.join(" ")), "");
  }

  return lines.slice(0, linesPerPage);
}

const textAt = (x: number, y: number, text: string) =>
  `BT /F1 9 Tf ${x} ${y} Td (${text.replace(/[\\()]/g, "\\$&")}) Tj ET\n`;

// With a running header and a numbered footer, which the import removes.
function pageContent(page: number): string {
  const body = bodyLines(page)
    .map((line, index) => (line ? textAt(54, 726 - index * leading, line) : ""))
    .join("");

  return (
    textAt(54, 756, "Synthetic product manual - test data only") +
    body +
    textAt(280, 24, `Page ${page} of ${pageCount}`)
  );
}

function buildManual(): Buffer {
  // Objects 1 to 3 are the catalog, the page tree and the font. Each page is
  // then a page object followed by its content stream.
  const pageId = (index: number) => 4 + index * 2;
  const pages = Array.from({ length: pageCount }, (_, index) => index);
  const objects: Buffer[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pageCount} /Kids [${pages
      .map((index) => `${pageId(index)} 0 R`)
      .join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ].map((object) => Buffer.from(object));

  for (const index of pages) {
    const stream = deflateSync(Buffer.from(pageContent(index + 1), "latin1"));
    objects.push(
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId(index) + 1} 0 R >>`,
      ),
      Buffer.concat([
        Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`),
        stream,
        Buffer.from("\nendstream"),
      ]),
    );
  }

  const parts = [Buffer.from("%PDF-1.7\n")];
  let length = parts[0].length;
  const offsets = objects.map((object, index) => {
    const offset = length;
    const part = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from("\nendobj\n"),
    ]);
    parts.push(part);
    length += part.length;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
    ),
  );

  return Buffer.concat(parts);
}

function main(args: string[]): void {
  const [path] = args;
  if (args.length !== 1 || !path) {
    console.error("Usage: npm run manual:generate -- <file.pdf>");
    process.exitCode = 1;
    return;
  }

  const pdf = buildManual();
  writeFileSync(path, pdf);
  console.log(`${path}: ${pageCount} pages, ${pdf.length} bytes`);
}

main(process.argv.slice(2));
