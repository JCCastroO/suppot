import { describe, expect, it } from "vitest";

import { maxQuestionLength } from "@/features/chat";

import { questionSetSchema } from "./question-schema";

const answerable = {
  id: "answerable",
  question: "How long do I have?",
  answerable: true,
  expectedSources: [{ document: "refund-policy.pdf", page: 1 }],
  mustInclude: ["30 days"],
  notes: "",
  tags: [],
  passage: "You have 30 days",
};

const unanswerable = {
  id: "unanswerable",
  question: "Do you sell gift cards?",
  answerable: false,
  expectedSources: [],
  mustInclude: [],
  notes: "",
  tags: ["near-subject"],
};

const accepts = (...entries: object[]) =>
  questionSetSchema.safeParse(entries).success;

// A key set to undefined is left out, as JSON has no such value.
const without = (entry: object, key: string) =>
  JSON.parse(JSON.stringify({ ...entry, [key]: undefined })) as object;

describe("question set schema", () => {
  it("accepts an answerable and an unanswerable entry", () => {
    expect(accepts(answerable, unanswerable)).toBe(true);
  });

  it("accepts a previousQuestion", () => {
    expect(accepts({ ...answerable, previousQuestion: "And shoes?" })).toBe(
      true,
    );
  });

  it.each([
    "id",
    "question",
    "answerable",
    "expectedSources",
    "mustInclude",
    "notes",
    "tags",
  ])("rejects an entry without %s", (key) => {
    expect(accepts(without(answerable, key))).toBe(false);
    expect(accepts(without(unanswerable, key))).toBe(false);
  });

  it("rejects a duplicate id", () => {
    expect(accepts(answerable, { ...unanswerable, id: answerable.id })).toBe(
      false,
    );
  });

  describe.each(["question", "previousQuestion"])("%s", (key) => {
    const withText = (text: string) => ({ ...answerable, [key]: text });
    const longest = "a".repeat(maxQuestionLength);

    it("accepts the limit of POST /api/messages, after trimming", () => {
      expect(accepts(withText(longest))).toBe(true);
      expect(accepts(withText(`  ${longest}\n`))).toBe(true);
    });

    it("rejects one character over it", () => {
      expect(accepts(withText(`${longest}a`))).toBe(false);
    });

    it("counts UTF-16 code units, as the API does", () => {
      expect(accepts(withText("😀".repeat(maxQuestionLength / 2 + 1)))).toBe(
        false,
      );
    });

    it.each([
      ["blank text", "  "],
      ["a null character", "a\0"],
    ])("rejects %s, as the API does", (_, text) => {
      expect(accepts(withText(text))).toBe(false);
    });
  });

  it.each([
    ["without expectedSources", without(answerable, "expectedSources")],
    ["with no expected source", { ...answerable, expectedSources: [] }],
    ["without passage", without(answerable, "passage")],
    ["with an empty passage", { ...answerable, passage: "" }],
  ])("rejects an answerable entry %s", (_, entry) => {
    expect(accepts(entry)).toBe(false);
  });

  it.each([
    ["expectedSources", { expectedSources: answerable.expectedSources }],
    ["a passage", { passage: answerable.passage }],
  ])("rejects an unanswerable entry with %s", (_, extra) => {
    expect(accepts({ ...unanswerable, ...extra })).toBe(false);
  });

  it.each([
    ["an unknown tag", { tags: ["paraphrased"] }],
    ["an unknown field", { previousQuestions: "And shoes?" }],
  ])("rejects %s, which is likely a typing error", (_, extra) => {
    expect(accepts({ ...answerable, ...extra })).toBe(false);
  });
});
