import { describe, expect, it } from "vitest";

import type { RetrievedChunk } from "@/features/knowledge";

import { checkAnswer, notFoundAnswer } from "./check-answer";

const chunk = (number: number): RetrievedChunk => ({
  chunkId: `chunk-${number}`,
  documentName: `manual-${number}.pdf`,
  page: number + 10,
  content: `excerpt ${number}`,
  similarity: 1 - number / 10,
});

const chunks = [1, 2, 3].map(chunk);

const source = (number: number) => ({
  citationNumber: number,
  chunkId: `chunk-${number}`,
  documentName: `manual-${number}.pdf`,
  page: number + 10,
  excerpt: `excerpt ${number}`,
  score: 1 - number / 10,
});

const check = (text: string) => checkAnswer(text, chunks);

describe("the citations of an answer", () => {
  it("give an answered result with their sources", () => {
    expect(check("Free for 30 days [2].")).toEqual({
      outcome: "answered",
      content: "Free for 30 days [2].",
      sources: [source(2)],
    });
  });

  it.each(["Free [1][2].", "Free [1, 2].", "Free [1,2].", "Free [ 1 , 2 ]."])(
    "are 1 and 2, written as [1][2]: %j",
    (text) => {
      expect(check(text)).toMatchObject({
        content: "Free [1][2].",
        sources: [source(1), source(2)],
      });
    },
  );

  it.each([
    ["Free [1] [2].", "Free [1][2]."],
    ["Free [1], [2].", "Free [1][2]."],
    ["Free [1, 1].", "Free [1]."],
  ])("in a row are written together: %j", (text, content) => {
    expect(check(text)).toMatchObject({ content });
  });

  it("are not renumbered, and a number used twice gives one source", () => {
    expect(check("Paid [3]. Free [1]. Paid again [3].")).toMatchObject({
      content: "Paid [3]. Free [1]. Paid again [3].",
      sources: [source(1), source(3)],
    });
  });

  it.each([
    ["Free [0] today [1].", "Free today [1]."],
    ["Free [4] today [1].", "Free today [1]."],
    ["Free today [9]. Ok [1]", "Free today. Ok [1]"],
    ["Free [9], then paid [1]", "Free, then paid [1]"],
    ["Free today [1] [9]!", "Free today [1]!"],
    ["Free [1, 9].", "Free [1]."],
    ["Free [9, 2, 0].", "Free [2]."],
    ["Free [1][9][2].", "Free [1][2]."],
    ["[9] Free [1].", "Free [1]."],
    ["Yes.\n[9] Free [1].", "Yes.\nFree [1]."],
    ["Free [9]\nPaid [1]", "Free\nPaid [1]"],
    ["Free [1].\n  [9] Paid.", "Free [1].\n  Paid."],
    ["- [9] Free [1]", "- Free [1]"],
    ["Free ([9] days) [1]", "Free (days) [1]"],
    ["Free [9]today [1]", "Free today [1]"],
    ["Free[9] today [1]", "Free today [1]"],
  ])("that were not provided are removed: %j", (text, content) => {
    expect(check(text)).toMatchObject({ outcome: "answered", content });
  });

  it.each([
    "Sizes [S], [M] and [2024] [1].",
    "See [the guide](https://example.com/a) [1].",
    "- [ ] Send [] back [1].",
    "Press [1 pair] [1].",
    "Steps:\n\n1. Open it [1].\n   - Then  close it.\n\n    code    block",
  ])("leave other text as it is: %j", (text) => {
    expect(check(text)).toMatchObject({ content: text });
  });

  it.each(["[", "[1", "[1, ", "[1,2", "[ 12 ,", "[9"])(
    "cut off at the end are removed: %j",
    (cut) => {
      expect(check(`Free [2]. More ${cut}`)).toMatchObject({
        content: "Free [2]. More",
        sources: [source(2)],
      });
      expect(check(`Free [2]. ${cut}\n`)).toMatchObject({
        content: "Free [2].",
      });
    },
  );
});

describe("a result without an answer", () => {
  it("has a fixed content and no sources", () => {
    expect(notFoundAnswer).toEqual({
      outcome: "not_found",
      content: "I couldn't find this in the help documents.",
      sources: [],
    });
  });

  it.each([
    "",
    " \n",
    "NO_ANSWER",
    " NO_ANSWER, but see [1].",
    "Returns are free.",
    "Returns are free [0].",
    "Returns are free [4, 5].",
    "Returns are free [1",
    "No",
  ])("is what %j gives", (text) => {
    expect(check(text)).toEqual(notFoundAnswer);
  });

  it("is what any citation gives without excerpts", () => {
    expect(checkAnswer("Free [1].", [])).toEqual(notFoundAnswer);
  });
});

describe("a long text", () => {
  it.each([" ", "[1] ", "[1, ", "[1,", "["])(
    "is checked quickly when it repeats %j",
    (part) => {
      const started = performance.now();

      check(`a${part.repeat(20_000)}b`);

      expect(performance.now() - started).toBeLessThan(1000);
    },
  );
});
