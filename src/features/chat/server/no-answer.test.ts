import { describe, expect, it } from "vitest";

import { createHoldBack, isNoAnswer } from "./no-answer";

/** What each delta releases, in order. */
const release = (...deltas: string[]) => deltas.map(createHoldBack());

/** Every way to cut the text in two, and the text one character at a time. */
const splitsOf = (text: string) => [
  ...Array.from({ length: text.length + 1 }, (_, at) => [
    text.slice(0, at),
    text.slice(at),
  ]),
  [...text],
];

describe("the hold-back of NO_ANSWER", () => {
  it.each(["", " ", "\n\n", "N", "NO_", "NO_ANSWE", " \n NO_AN"])(
    "releases nothing while the text could become it: %j",
    (text) => {
      expect(release(text)).toEqual([""]);
    },
  );

  it.each(["NO_ANSWER", "  \nNO_ANSWER", "NO_ANSWER, sorry [1]."])(
    "releases nothing of %j, split at every position",
    (text) => {
      for (const deltas of splitsOf(text)) {
        expect(release(...deltas).join("")).toBe("");
      }
    },
  );

  it.each([
    "No, you cannot [1].",
    "NO_ANSWERS are not given [1].",
    "NOTE: returns are free [1].",
    "  \n No, you cannot.",
    "You can [1]. NO_ANSWER is a code.",
    "no_answer",
  ])("releases %j complete, split at every position", (text) => {
    for (const deltas of splitsOf(text)) {
      const released = release(...deltas).join("");

      // NO_ANSWERS starts with the word itself, so it stays held.
      expect(released).toBe(text.startsWith("NO_ANSWER") ? "" : text);
    }
  });

  it("releases the held text as soon as it differs, then each delta", () => {
    expect(release(" N", "o", ", you", " cannot")).toEqual([
      "",
      " No",
      ", you",
      " cannot",
    ]);
  });

  it("keeps what it holds when the stream ends while still in doubt", () => {
    // The final `done` event carries the content, so there is nothing to flush.
    expect(release("N", "O").join("")).toBe("");
  });
});

describe("a final text", () => {
  it.each([
    "NO_ANSWER",
    " \nNO_ANSWER\n",
    "NO_ANSWER. The excerpts say nothing [1].",
  ])("is no answer: %j", (text) => {
    expect(isNoAnswer(text)).toBe(true);
  });

  it.each(["", "NO_ANSWE", "No, you cannot.", "Reply: NO_ANSWER"])(
    "is an answer: %j",
    (text) => {
      expect(isNoAnswer(text)).toBe(false);
    },
  );
});
