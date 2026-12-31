// The data of one run of the evaluation, which `npm run eval` saves as JSON and
// a person completes with the review (spec 11, requirement 6). The report is
// rendered from this alone. No database, network or configuration access: the
// types of the features are imported as types only.

import { z } from "zod";

import type { AnswerResult } from "@/features/chat";
import { err, ok, type Result } from "@/shared/lib/result";

type ErrorCode = Extract<AnswerResult, { outcome: "error" }>["errorCode"];
type NotFoundReason = Extract<
  AnswerResult,
  { outcome: "not_found" }
>["reason"];

// Written as objects so that the typecheck finds a code that is added or removed
// in the chat feature.
const errorCode = z.enum({
  RATE_LIMITED: "RATE_LIMITED",
  UNAVAILABLE: "UNAVAILABLE",
  TIMEOUT: "TIMEOUT",
  QUOTA_EXHAUSTED: "QUOTA_EXHAUSTED",
  INVALID_REQUEST: "INVALID_REQUEST",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} satisfies { [Code in ErrorCode]: Code });

const notFoundReason = z.enum({
  below_threshold: "below_threshold",
  no_answer: "no_answer",
  no_valid_citation: "no_valid_citation",
} satisfies { [Reason in NotFoundReason]: Reason });

const count = z.int().nonnegative();
const text = z.string();

const expectedSource = z.object({ document: text, page: z.int().positive() });

const chunk = z.object({
  documentName: text,
  page: z.int().positive(),
  similarity: z.number(),
  content: text,
});

const citedSource = z.object({
  citationNumber: z.int().positive(),
  documentName: text,
  page: z.int().positive(),
  excerpt: text,
});

const usage = z.object({
  embeddingTokens: count,
  inputTokens: count,
  outputTokens: count,
});

// A call whose usage is known. The cost is in millionths of a dollar.
const paid = { usage, costMicros: count, durationMs: count };

// The chunks are in the order of the search, the closest first.
const searched = { chunks: z.array(chunk) };

/** The `previousQuestion` of a follow-up, asked first and not scored. */
const previousTurn = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("answered"), ...paid }),
  z.object({ outcome: z.literal("not_found"), ...paid }),
  z.object({
    outcome: z.literal("error"),
    errorCode,
    reservedCostMicros: count,
    durationMs: count,
  }),
]);

const result = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("answered"),
    content: text,
    sources: z.array(citedSource),
    ...searched,
    ...paid,
  }),
  z.object({
    outcome: z.literal("not_found"),
    reason: notFoundReason,
    content: text,
    ...searched,
    ...paid,
  }),
  // The last two are left out only for a question that was never sent, because
  // the previous one failed.
  z.object({
    outcome: z.literal("error"),
    errorCode,
    chunks: z.array(chunk).optional(),
    reservedCostMicros: count.optional(),
    durationMs: count.optional(),
  }),
  // The run stopped at the monthly cap before this question.
  z.object({ outcome: z.literal("not_asked") }),
]);

// `null` until a person fills it in.
const verdict = z
  .enum(["correct", "partial", "wrong"], {
    error: 'must be "correct", "partial", "wrong" or null',
  })
  .nullable();
const inventsPolicy = z
  .boolean({ error: "must be true, false or null" })
  .nullable();

const entry = {
  // The report writes the id outside fenced blocks, also in tables.
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
    error: "must be lower-case words joined by hyphens",
  }),
  question: text,
  previousQuestion: text.optional(),
  mustInclude: z.array(text),
  previousTurn: previousTurn.optional(),
  result,
};

const question = z
  .discriminatedUnion("answerable", [
    z.object({
      ...entry,
      answerable: z.literal(true),
      expectedSources: z.array(expectedSource).min(1),
      review: z.strictObject({ verdict }),
    }),
    z.object({
      ...entry,
      answerable: z.literal(false),
      expectedSources: z.array(expectedSource).max(0),
      review: z.strictObject({ verdict, inventsPolicy }),
    }),
  ])
  .superRefine((asked, context) => {
    const issue = (path: string[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    const { previousQuestion, previousTurn, result, review } = asked;

    // Only a question that the run did not reach may have no previous turn.
    if (previousTurn && previousQuestion === undefined) {
      issue(["previousTurn"], "there is no previousQuestion");
    }
    if (
      !previousTurn &&
      previousQuestion !== undefined &&
      result.outcome !== "not_asked"
    ) {
      issue(["previousTurn"], "is needed with a previousQuestion");
    }

    if (previousTurn?.outcome === "error") {
      const unsent =
        result.outcome === "error" &&
        result.chunks === undefined &&
        result.reservedCostMicros === undefined &&
        result.durationMs === undefined;
      if (!unsent) {
        issue(
          ["result"],
          "must be an error with no chunks, cost or duration, because the previous question failed",
        );
      }
    } else if (
      result.outcome === "error" &&
      (result.reservedCostMicros === undefined ||
        result.durationMs === undefined)
    ) {
      issue(["result"], "needs reservedCostMicros and durationMs");
    }

    const answered =
      result.outcome === "answered" || result.outcome === "not_found";
    const reviewed =
      review.verdict !== null ||
      ("inventsPolicy" in review && review.inventsPolicy !== null);
    if (!answered && reviewed) {
      issue(["review"], "must stay null: it has no answer to review");
    }
  });

export const runSchema = z.object({
  startedAt: z.iso.datetime(),
  /** Of the whole run. */
  durationMs: count,
  configuration: z.object({
    questionSet: text,
    questionSetHash: text,
    gitCommit: text,
    /** Outside docs/eval/. */
    uncommittedChanges: z.boolean(),
    aiProvider: text,
    answerModel: text,
    reasoningEffort: text,
    embeddingModel: text,
    promptVersion: text,
    topK: z.int().positive(),
    minSimilarity: z.number(),
    maxChunkTokens: z.int().positive(),
    documents: z.array(
      z.object({
        name: text,
        pageCount: z.int().positive().nullable(),
        importedAt: z.iso.datetime(),
      }),
    ),
  }),
  /** Every question of the set, also those that were not asked. */
  questions: z.array(question).superRefine((questions, context) => {
    const ids = new Set<string>();
    questions.forEach(({ id }, index) => {
      if (ids.has(id)) {
        context.addIssue({
          code: "custom",
          path: [index, "id"],
          message: `Duplicate id ${id}`,
        });
      }
      ids.add(id);
    });
  }),
});

export type Run = z.infer<typeof runSchema>;
export type RunQuestion = Run["questions"][number];

// An issue of a question names it by its id, which a person can search for.
function locate(data: unknown, path: PropertyKey[]): string {
  const [first, index, ...rest] = path;
  if (first === "questions" && typeof index === "number") {
    const id = (data as { questions: { id?: unknown }[] }).questions[index]?.id;
    if (typeof id === "string") {
      return `question ${JSON.stringify(id)}, ${rest.join(".")}`;
    }
  }
  return path.join(".") || "the file";
}

/** Checks run data, such as a reviewed JSON file, before it is rendered. */
export function parseRun(data: unknown): Result<Run, "INVALID_RUN"> {
  const parsed = runSchema.safeParse(data);
  if (parsed.success) return ok(parsed.data);

  const issues = parsed.error.issues.map(
    ({ path, message }) => `${locate(data, path)}: ${message}`,
  );
  return err("INVALID_RUN", issues.join("\n"));
}

export function toReportJson(run: Run): string {
  return `${JSON.stringify(run, null, 2)}\n`;
}
