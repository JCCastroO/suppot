// Builds the lines and paragraphs of a page from its positioned text items, in
// the order of the content stream. Sorting by position would mix columns.

export type PdfTextItem = {
  str: string;
  /** [a, b, c, d, x, y] of the PDF text matrix. */
  transform: number[];
  width: number;
  height: number;
};

type Line = {
  text: string;
  // The direction of the text, as a unit vector. Positions are measured along
  // it and across it, so that rotated text reads like upright text.
  directionX: number;
  directionY: number;
  baseline: number;
  end: number;
  height: number;
};

// All in multiples of the font height.
const sameLine = 0.5;
const wordGap = 0.15;
// Lines of one paragraph are rarely further apart than this: a line spacing of
// 1.5 in a word processor is about 1.85 font heights.
const widestLineDistance = 2;
// A paragraph gap is this much larger than the line distance.
const paragraphFactor = 1.2;

function toLines(items: PdfTextItem[]): Line[] {
  const lines: Line[] = [];
  let line: Line | undefined;
  let space = false;

  for (const { str, transform, width, height } of items) {
    const text = str.trim();
    if (!text) {
      space ||= str !== "";
      continue;
    }

    const [a, b, c, d, x, y] = transform;
    const length = Math.hypot(a, b) || 1;
    const directionX = a / length;
    const directionY = b / length;
    const start = x * directionX + y * directionY;
    const baseline = y * directionX - x * directionY;
    const size = height || Math.hypot(c, d);

    if (
      line &&
      directionX * line.directionX + directionY * line.directionY > 0.99 &&
      Math.abs(baseline - line.baseline) <= sameLine * Math.min(size, line.height)
    ) {
      const separate =
        space || /^\s/.test(str) || start - line.end > wordGap * size;
      line.text += separate ? ` ${text}` : text;
      line.end = start + width;
    } else {
      line = {
        text,
        directionX,
        directionY,
        baseline,
        end: start + width,
        height: size,
      };
      lines.push(line);
    }
    space = /\s$/.test(str);
  }

  return lines;
}

/** The distance from a line down to the next, in font heights of the smaller. */
function distance(previous: Line, next: Line): number {
  return (previous.baseline - next.baseline) / Math.min(previous.height, next.height);
}

// The median distance between lines of one size, limited so that a page of
// one-line paragraphs does not count their gap as the line distance.
function lineDistance(lines: Line[]): number {
  const distances = lines
    .slice(1)
    .flatMap((line, index) => {
      const previous = lines[index];
      const gap = distance(previous, line);

      return gap > 0 && Math.abs(line.height - previous.height) < 0.5
        ? [gap]
        : [];
    })
    .sort((first, second) => first - second);
  const median = distances[Math.floor((distances.length - 1) / 2)];

  return Math.min(median ?? widestLineDistance, widestLineDistance);
}

/** The paragraphs of a page, each as its lines. */
export function groupPdfLines(items: PdfTextItem[]): string[][] {
  const lines = toLines(items);
  const limit = lineDistance(lines) * paragraphFactor;
  const paragraphs: string[][] = [];

  lines.forEach((line, index) => {
    const gap = index > 0 ? distance(lines[index - 1], line) : undefined;

    // A move up the page starts another column or block.
    if (gap === undefined || gap < 0 || gap > limit) paragraphs.push([]);
    paragraphs[paragraphs.length - 1].push(line.text.replace(/\s+/g, " "));
  });

  return paragraphs;
}
