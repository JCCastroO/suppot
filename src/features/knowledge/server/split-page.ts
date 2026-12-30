// Splits the text of one page into overlapping chunks. A chunk is a range of the
// page, so its content is exactly what the page says.

import { countTokens } from "./count-tokens";

export const maxTokens = 500;
export const minOverlapTokens = 50;
export const maxOverlapTokens = 80;

// Longer text is counted from its start first, so that what is far over the
// limit is not counted whole, again and again.
const firstLook = 2_000;

/** `newStart` is where the text that the previous chunk does not have begins. */
export type ChunkRange = { start: number; newStart: number; end: number };

type Span = { from: number; to: number };

/** Paragraphs are separated by an empty line. */
function paragraphsOf(text: string): Span[] {
  let from = 0;

  return text.split("\n\n").map((paragraph) => {
    const span = { from, to: from + paragraph.length };
    from = span.to + 2;
    return span;
  });
}

// A run of end marks, only matched from its start: from every position, a long
// run would take quadratic time. Chinese and Japanese need no space after it.
const sentenceEnd =
  /(?<![.!?…])[.!?…]+["'”’)\]]*(?=\s)|(?<![。！？])[。！？]+["'”’」』）]*/g;

function sentencesOf(text: string, { from, to }: Span): Span[] {
  const slice = text.slice(from, to);
  const sentences: Span[] = [];
  let start = 0;
  const add = (end: number) => {
    const sentence = slice.slice(start, end);
    const trimmed = sentence.trimStart();
    if (trimmed) {
      sentences.push({ from: from + end - trimmed.length, to: from + end });
    }
    start = end;
  };

  for (const match of slice.matchAll(sentenceEnd)) {
    add(match.index + match[0].length);
  }
  add(slice.length);

  return sentences;
}

function wordsOf(text: string, { from, to }: Span): Span[] {
  return [...text.slice(from, to).matchAll(/\S+/g)].map((match) => ({
    from: from + match.index,
    to: from + match.index + match[0].length,
  }));
}

// From a paragraph down. A word is split between its characters.
const splitters = [sentencesOf, wordsOf];

/**
 * The largest n up to `count` for which `fits(n)` holds, or 0. Assumes that
 * what does not fit does not fit when it grows. The result and the failure of
 * the next n are always tested.
 */
function furthest(count: number, fits: (n: number) => boolean): number {
  let low = 0;
  let step = 1;
  while (low + step <= count && fits(low + step)) {
    low += step;
    step *= 2;
  }

  let high = Math.min(low + step, count + 1);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle;
  }

  return low;
}

/**
 * The chunks of a page. `text` has no white space at its ends, one line break
 * between lines and two between paragraphs.
 */
export function splitPage(text: string): ChunkRange[] {
  if (!text) return [];

  // Where a character, as a reader sees it, starts. Only found if a word is cut.
  let characterStarts: Uint8Array | undefined;
  const ranges: ChunkRange[] = [];
  // The chunk being filled, and where the overlap of the one after it starts.
  let chunk: (ChunkRange & { nextStart?: number }) | undefined;
  let overlapStart: number | undefined;

  const tokens = (from: number, to: number) =>
    countTokens(text.slice(from, to));
  function fits(from: number, to: number): boolean {
    for (let length = firstLook; length < to - from; length *= 2) {
      if (tokens(from, from + length) > maxTokens) return false;
    }
    return tokens(from, to) <= maxTokens;
  }

  // Moves off the second half of a surrogate pair.
  const wholeCodePoint = (at: number) =>
    /[\uDC00-\uDFFF]/.test(text[at]) && /[\uD800-\uDBFF]/.test(text[at - 1])
      ? at - 1
      : at;
  // The start of the character, as a reader sees it, that holds `at`.
  function characterStart(at: number): number {
    if (!characterStarts) {
      characterStarts = new Uint8Array(text.length);
      for (const { index } of new Intl.Segmenter().segment(text)) {
        characterStarts[index] = 1;
      }
    }
    while (at > 0 && !characterStarts[at]) at--;
    return at;
  }
  const startsWord = (at: number) =>
    /\s/.test(text[at - 1]) && !/\s/.test(text[at]);

  /** Where the last 50 to 80 tokens of the new text from `from` to `to` start. */
  function overlapOf(from: number, to: number): number {
    const all = tokens(from, to);
    if (all < minOverlapTokens) return from;

    for (let at = to - 1; at > from; at--) {
      if (!startsWord(at)) continue;
      const count = tokens(at, to);
      if (count < minOverlapTokens) continue;
      if (count <= maxOverlapTokens) return at;
      break;
    }
    if (all <= maxOverlapTokens) return from;

    // No word starts in the range, so a long word is cut.
    const length = furthest(
      to - from - 1,
      (n) => tokens(wholeCodePoint(to - n), to) < minOverlapTokens,
    );
    const at = wholeCodePoint(to - length - 1);
    const start = characterStart(at);

    return start > from && tokens(start, to) <= maxOverlapTokens ? start : at;
  }

  /** Where to cut a word that is too long, or `from` if nothing of it fits. */
  function cutWord(start: number, { from, to }: Span): number {
    const length = furthest(to - from - 1, (n) =>
      fits(start, wholeCodePoint(from + n)),
    );
    const at = length > 0 ? wholeCodePoint(from + length) : from;
    const boundary = characterStart(at);

    if (boundary > from && fits(start, boundary)) return boundary;
    // The character may fit whole in the next chunk, so this one ends before it.
    // With no chunk to end, it does not fit beside the overlap, and is cut
    // between its code points.
    return boundary <= from && chunk ? from : at;
  }

  function nextStartOf(open: NonNullable<typeof chunk>): number {
    return (open.nextStart ??= overlapOf(open.newStart, open.end));
  }

  function close() {
    if (!chunk) throw new Error("No text fits in a chunk");

    const { start, newStart, end } = chunk;
    ranges.push({ start, newStart, end });
    overlapStart = nextStartOf(chunk);
    chunk = undefined;
  }

  function pack(spans: Span[], level: number) {
    let next = 0;

    while (next < spans.length) {
      const span = spans[next];
      const start = chunk?.start ?? overlapStart ?? span.from;
      const newStart = chunk?.newStart ?? span.from;
      const added = furthest(spans.length - next, (n) =>
        fits(start, spans[next + n - 1].to),
      );

      if (added > 0) {
        next += added;
        chunk = { start, newStart, end: spans[next - 1].to };
      } else if (chunk && fits(nextStartOf(chunk), span.to)) {
        // It fits whole in the next chunk.
        close();
      } else if (level < splitters.length) {
        pack(splitters[level](text, span), level + 1);
        next++;
      } else {
        const cut = cutWord(start, span);
        if (cut > span.from) {
          chunk = { start, newStart, end: cut };
          spans[next] = { from: cut, to: span.to };
        }
        close();
      }
    }
  }

  pack(paragraphsOf(text), 0);
  if (chunk) close();

  return ranges;
}
