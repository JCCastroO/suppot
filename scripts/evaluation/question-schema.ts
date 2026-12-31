// The format of the two question files of the evaluation (spec 11):
// questions.json, and held-out-questions.json for one final check.

import { z } from "zod";

import { maxQuestionLength } from "@/features/chat";

const tag = z.enum([
  "paraphrase",
  "follow-up",
  "table",
  "next-page",
  "instruction-attack",
  "near-subject",
]);

// What POST /api/messages accepts: the script asks the chat feature directly,
// so nothing else would refuse a question that a visitor cannot send.
const asked = z
  .string()
  .trim()
  .min(1)
  // Not .max(), which counts code points and not the length of the string.
  .refine((text) => text.length <= maxQuestionLength, {
    error: `Longer than ${maxQuestionLength} characters`,
  })
  .refine((text) => !text.includes("\0"), { error: "Has a null character" });

const source = z.strictObject({
  document: z.string().min(1),
  page: z.int().positive(),
});

const entry = {
  id: z.string().min(1),
  question: asked,
  /** Asked first in the same conversation, and not scored. */
  previousQuestion: asked.optional(),
  /** A hint for the manual review: a correct answer may use other words. */
  mustInclude: z.array(z.string().min(1)),
  notes: z.string(),
  tags: z.array(tag),
};

const question = z.discriminatedUnion("answerable", [
  z.strictObject({
    ...entry,
    answerable: z.literal(true),
    /** Every page that the answer needs. */
    expectedSources: z.array(source).min(1),
    /** The exact text of the document that holds the answer. */
    passage: z.string().min(1),
  }),
  z.strictObject({
    ...entry,
    answerable: z.literal(false),
    expectedSources: z.array(source).max(0),
  }),
]);

export const questionSetSchema = z.array(question).superRefine((set, context) => {
  const ids = new Set<string>();
  set.forEach(({ id }, index) => {
    if (ids.has(id)) {
      context.addIssue({
        code: "custom",
        message: `Duplicate id ${id}`,
        path: [index, "id"],
      });
    }
    ids.add(id);
  });
});

export type Question = z.infer<typeof question>;
export type Tag = z.infer<typeof tag>;
