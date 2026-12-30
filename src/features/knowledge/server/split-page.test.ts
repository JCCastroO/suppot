import { describe, expect, it } from "vitest";

import { countTokens } from "./count-tokens";
import { splitPage, type ChunkRange } from "./split-page";

// The rules of a page, checked on the ranges. chunk-pages.test.ts covers the
// document.

const tokensOf = (text: string, { start, end }: ChunkRange) =>
  countTokens(text.slice(start, end));

/** The CPU time of this thread, in ms: waiting for a busy machine is left out. */
function cpuTimeOf(run: () => void): number {
  const started = process.threadCpuUsage();
  run();
  const { user, system } = process.threadCpuUsage(started);
  return (user + system) / 1_000;
}

const startsWord = (text: string, at: number) =>
  /\s/.test(text[at - 1]) && /\S/.test(text[at]);

// An overlap starts inside a word only when no word of the new text starts 50
// to 80 tokens from its end.
function expectWordBoundary(text: string, previous: ChunkRange, start: number) {
  if (start === previous.newStart || startsWord(text, start)) return;

  for (let at = previous.newStart + 1; at < previous.end; at++) {
    if (!startsWord(text, at)) continue;
    const count = countTokens(text.slice(at, previous.end));
    expect(count >= 50 && count <= 80).toBe(false);
  }
}

// New text starts and ends between characters, as a reader sees them, unless a
// character is too long to fit in a chunk beside the longest overlap.
function expectWholeCharacters(text: string, ranges: ChunkRange[]) {
  const characters = new Intl.Segmenter().segment(text);

  for (const { newStart, end } of ranges) {
    for (const at of [newStart, end]) {
      const character = characters.containing(at);
      if (!character || character.index === at) continue;
      expect(countTokens(character.segment)).toBeGreaterThan(500 - 80);
    }
  }
}

// The limits, the overlaps and that no text is lost, for any page.
function expectValid(text: string, ranges: ChunkRange[]) {
  let covered = 0;

  ranges.forEach((range, index) => {
    const { start, newStart, end } = range;
    expect(tokensOf(text, range)).toBeLessThanOrEqual(500);

    // Only white space lies between the new text of two chunks.
    expect(text.slice(covered, newStart).trim()).toBe("");
    expect(newStart).toBeGreaterThanOrEqual(covered);
    expect(end).toBeGreaterThan(newStart);
    covered = end;

    // Well formed: no surrogate pair is split.
    expect(text.slice(start, end).isWellFormed()).toBe(true);
    expect(text.slice(newStart, end).isWellFormed()).toBe(true);

    if (index === 0) {
      expect(start).toBe(newStart);
      return;
    }
    const previous = ranges[index - 1];
    expect(start).toBeGreaterThanOrEqual(previous.newStart);
    expect(start).toBeLessThan(previous.end);

    const newTokens = countTokens(
      text.slice(previous.newStart, previous.end),
    );
    const overlap = countTokens(text.slice(start, previous.end));
    if (newTokens < 50) {
      expect(start).toBe(previous.newStart);
    } else {
      expect(overlap).toBeGreaterThanOrEqual(50);
      expect(overlap).toBeLessThanOrEqual(80);
      expectWordBoundary(text, previous, start);
    }
  });

  expect(covered).toBe(text.length);
  expectWholeCharacters(text, ranges);
}

function split(text: string): ChunkRange[] {
  const ranges = splitPage(text);
  expectValid(text, ranges);
  return ranges;
}

const sentence = (n: number) =>
  `Sentence number ${n} explains one more rule about returning an order.`;

const sentences = (count: number, first = 0) =>
  Array.from({ length: count }, (_, n) => sentence(first + n)).join(" ");

// A repeatable random number generator (mulberry32).
function random(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

const letters = (next: (below: number) => number, length: number) =>
  Array.from({ length }, () =>
    String.fromCharCode("a".charCodeAt(0) + next(26)),
  ).join("");

// A page of words of many kinds, in lines and paragraphs.
function variedPage(seed: number): string {
  const next = random(seed);
  const kinds = [
    () => letters(next, 1 + next(10)),
    () => `${letters(next, 1 + next(8))}.`,
    () => `${next(100000)}`,
    () => "😀👍🏽👨‍👩‍👧".repeat(1 + next(5)),
    () => "返品は三十日以内です。".repeat(1 + next(20)),
    () => "界".repeat(1 + next(200)),
    () => letters(next, next(20) === 0 ? 3000 : 30),
    () => "USD 6.95 | 3 to 5 days",
    () => "<|endoftext|>",
    () => "é̂".repeat(1 + next(4)),
    () => "🇧🇷".repeat(1 + next(400)),
    () => "ที่".repeat(1 + next(900)),
    () => "क्षि".repeat(1 + next(600)),
  ];
  // Each page favours one kind, for long runs of it.
  const favourite = next(kinds.length);
  let text = "";

  for (let words = 100 + next(700); words > 0; words--) {
    text += kinds[next(4) === 0 ? favourite : next(kinds.length)]();
    const separator = next(40);
    text += separator === 0 ? "\n\n" : separator < 5 ? "\n" : " ";
  }

  return text.trim();
}

describe("splitPage", () => {
  it("returns nothing for an empty page", () => {
    expect(splitPage("")).toEqual([]);
  });

  it("keeps a short page in one chunk", () => {
    const text = "Title\n\nOne line\nand another.";

    expect(split(text)).toEqual([{ start: 0, newStart: 0, end: text.length }]);
  });

  it("packs whole paragraphs until the next one would pass the limit", () => {
    const paragraphs = Array.from({ length: 30 }, (_, n) =>
      sentences(5, n * 5),
    );
    const text = paragraphs.join("\n\n");
    const ranges = split(text);

    expect(ranges.length).toBeGreaterThan(2);
    ranges.forEach((range, index) => {
      // Each chunk ends with a whole paragraph.
      expect([undefined, "\n"]).toContain(text[range.end]);
      expect(text.slice(0, range.end).endsWith("order.")).toBe(true);
      if (index === ranges.length - 1) return;

      const following = text.indexOf("\n\n", range.end + 2);
      const end = following === -1 ? text.length : following;
      expect(tokensOf(text, { ...range, end })).toBeGreaterThan(500);
    });
  });

  it("starts the next chunk with whole words of the previous one", () => {
    const text = Array.from({ length: 30 }, (_, n) => sentences(5, n * 5)).join(
      "\n\n",
    );

    for (const { start } of split(text).slice(1)) {
      expect(text[start - 1]).toMatch(/\s/);
      expect(text[start]).toMatch(/\S/);
    }
  });

  it("repeats all new text of a chunk that has fewer than 50 tokens of it", () => {
    // The long paragraph does not fit after the short one, but fits after its
    // overlap, which is the whole short one.
    const [full, short, long] = [
      sentences(33),
      sentences(2, 100),
      sentences(33, 200),
    ];
    expect(countTokens(`${full}\n\n${short}`)).toBeLessThanOrEqual(500);
    expect(countTokens(short)).toBeLessThan(50);
    expect(countTokens(`${short}\n\n${long}`)).toBeLessThanOrEqual(500);
    const text = [full, short, full, short, long].join("\n\n");
    const ranges = split(text);

    const small = ranges.findIndex(
      ({ newStart, end }) => countTokens(text.slice(newStart, end)) < 50,
    );
    expect(small).toBeGreaterThanOrEqual(0);
    expect(ranges[small + 1].start).toBe(ranges[small].newStart);
  });

  it("splits a long paragraph between sentences", () => {
    const text = sentences(150);
    const ranges = split(text);

    expect(ranges.length).toBeGreaterThan(2);
    for (const { end, newStart } of ranges) {
      expect(text.slice(newStart, end)).toMatch(/^Sentence .*order\.$/);
    }
  });

  it("treats the lines of a paragraph as one text when it looks for sentences", () => {
    const text = sentences(150).replaceAll(" one ", " one\n");

    for (const { end } of split(text)) {
      expect(text.slice(0, end).endsWith("order.")).toBe(true);
    }
  });

  it("fills the current chunk with the first sentences of a long paragraph", () => {
    const text = `Heading\n\n${sentences(150)}`;
    const [first] = split(text);

    expect(text.slice(0, first.end)).toMatch(/^Heading\n\nSentence [\s\S]*order\.$/);
    expect(tokensOf(text, first)).toBeGreaterThan(450);
  });

  it("splits a sentence that is too long between words", () => {
    const words = Array.from({ length: 900 }, (_, n) => `word${n}`);
    const text = words.join(" ");
    const ranges = split(text);

    expect(ranges.length).toBeGreaterThan(2);
    for (const { newStart, end } of ranges) {
      for (const word of text.slice(newStart, end).split(" ")) {
        expect(words).toContain(word);
      }
    }
  });

  it("moves a word that fits in the next chunk there whole", () => {
    const word = "xqzv".repeat(100);
    const text = `${"one two three ".repeat(70)}${word} end`;
    expect(countTokens(word)).toBeLessThan(400);
    const ranges = split(text);

    expect(ranges).toHaveLength(2);
    expect(text.slice(ranges[1].newStart, ranges[1].end)).toBe(`${word} end`);
  });

  // No word starts in the last 50 to 80 tokens, so the overlap cuts the word:
  // the size of the overlap counts more than the word boundary.
  it("cuts a word that is too long, also for the overlap", () => {
    const text = letters(random(1), 6000);
    const ranges = split(text);

    expect(ranges.length).toBeGreaterThan(2);
  });

  it.each([
    ["emoji", "😀".repeat(2000)],
    ["joined emoji", "👨‍👩‍👧‍👦".repeat(600)],
    ["combining marks", "é̂".repeat(2000)],
  ])("never cuts inside a character: %s", (_, text) => {
    const boundaries = new Set(
      [...new Intl.Segmenter().segment(text)].map(({ index }) => index),
    );
    boundaries.add(text.length);

    for (const { start, newStart, end } of split(text)) {
      for (const at of [start, newStart, end]) {
        expect(boundaries).toContain(at);
      }
    }
  });

  // The chunk has room for some code points of the next character, but not for
  // all of it.
  it.each([
    ["flags", 495, "🇧🇷", 400],
    ["combining accents", 499, "e\u0301", 1500],
    ["Thai", 498, "ที่", 900],
    ["Devanagari", 497, "क्षि", 600],
    ["skin tones", 496, "👍🏽", 500],
    ["family emoji", 484, "👨‍👩‍👧‍👦", 100],
  ])(
    "starts a chunk rather than cut a character that fits there: %s",
    (_, words, character, times) => {
      const text = "hello ".repeat(words) + character.repeat(times);
      const boundaries = new Set(
        [...new Intl.Segmenter().segment(text)].map(({ index }) => index),
      );
      boundaries.add(text.length);

      for (const { start, newStart, end } of split(text)) {
        for (const at of [start, newStart, end]) {
          expect(boundaries).toContain(at);
        }
      }
    },
  );

  // It fits in a chunk of its own, but not beside the overlap.
  it("cuts a character that does not fit beside the overlap", () => {
    const character = `e${"\u0301".repeat(460)}`;
    expect(countTokens(character)).toBeGreaterThan(420);
    expect(countTokens(character)).toBeLessThanOrEqual(500);

    split(`${"hello ".repeat(495)}${character} end`);
  });

  it("cuts a character that is longer than a chunk between code points", () => {
    split(`e${"́".repeat(3000)}`);
  });

  it("does not lose text of any page", () => {
    for (let seed = 1; seed <= 60; seed++) split(variedPage(seed));
  }, 60_000);

  const next = random(7);
  const cjk = Array.from({ length: 100_000 }, () =>
    String.fromCharCode(0x4e00 + next(20_000)),
  ).join("");

  // In ms.
  const limit = 5_000;

  it.each([
    ["one repeated letter", "a".repeat(100_000)],
    ["random letters", letters(random(2), 100_000)],
    ["letters and punctuation", "ab.c,d;e-f(g)".repeat(7_693)],
    ["end marks", "!".repeat(100_000)],
    ["digits", "1234567890".repeat(10_000)],
    ["random CJK", cjk],
    ["CJK sentences", "返品は三十日以内です。".repeat(9_091)],
    ["emoji", "😀👍🏽🎉".repeat(12_500)],
    ["combining marks on one letter", `e${"́".repeat(100_000)}`],
  ])(
    "chunks 100,000 characters without spaces in under 5 seconds: %s",
    (_, text) => {
      expect(text.length).toBeGreaterThanOrEqual(100_000);
      expect(text).not.toMatch(/\s/);

      let ranges: ChunkRange[] = [];
      let fastest = Infinity;
      // A busy machine only adds time, so one attempt within the limit is enough.
      for (let attempt = 1; attempt <= 3 && fastest >= limit; attempt++) {
        const time = cpuTimeOf(() => {
          ranges = splitPage(text);
        });
        fastest = Math.min(fastest, time);
      }

      expect(fastest).toBeLessThan(limit);
      expectValid(text, ranges);
    },
    60_000,
  );
});
