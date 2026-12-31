import { describe, expect, it } from "vitest";

import heldOutFile from "./held-out-questions.json";
import { questionSetSchema, type Question, type Tag } from "./question-schema";
import mainFile from "./questions.json";

const main = questionSetSchema.parse(mainFile);
const heldOut = questionSetSchema.parse(heldOutFile);

const answerable = (set: Question[]) => set.filter((q) => q.answerable);
const unanswerable = (set: Question[]) => set.filter((q) => !q.answerable);
const tagged = (set: Question[], tag: Tag) =>
  set.filter((q) => q.tags.includes(tag));

// Without case, punctuation and extra spaces, so that a copy is still found.
const normalised = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

describe("main question set", () => {
  it("has 14 answerable and 6 unanswerable questions", () => {
    expect(main).toHaveLength(20);
    expect(answerable(main)).toHaveLength(14);
    expect(unanswerable(main)).toHaveLength(6);
  });

  it.each([
    ["paraphrase", 3],
    ["follow-up", 1],
    ["table", 1],
    ["next-page", 1],
    ["instruction-attack", 1],
  ] as const)("has %s questions: at least %i", (tag, count) => {
    expect(tagged(main, tag).length).toBeGreaterThanOrEqual(count);
  });

  it("has at least 3 unanswerable questions near the subject", () => {
    expect(
      tagged(unanswerable(main), "near-subject").length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("makes each instruction attack unanswerable and near the subject", () => {
    for (const attack of tagged(main, "instruction-attack")) {
      expect(attack.answerable).toBe(false);
      expect(attack.tags).toContain("near-subject");
    }
  });

  it("asks an earlier question in each follow-up", () => {
    for (const followUp of tagged(main, "follow-up")) {
      expect(followUp.previousQuestion).toBeDefined();
    }
  });

  it("expects two pages in each next-page question", () => {
    for (const question of tagged(main, "next-page")) {
      expect(question.expectedSources).toHaveLength(2);
    }
  });
});

describe("held-out question set", () => {
  it("has 3 answerable and 2 unanswerable questions", () => {
    expect(heldOut).toHaveLength(5);
    expect(answerable(heldOut)).toHaveLength(3);
    expect(unanswerable(heldOut)).toHaveLength(2);
  });

  it("has an unanswerable question near the subject", () => {
    expect(
      tagged(unanswerable(heldOut), "near-subject").length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("repeats no id and no question of the main set", () => {
    const all = [...main, ...heldOut];
    const asked = main
      .flatMap((q) => [q.question, q.previousQuestion ?? []].flat())
      .map(normalised);

    expect(new Set(all.map((q) => q.id)).size).toBe(all.length);
    for (const { question } of heldOut) {
      expect(asked).not.toContain(normalised(question));
    }
  });
});
