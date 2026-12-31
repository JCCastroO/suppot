import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AnswerResult } from "@/features/chat";

import { askQuestions } from "./ask-questions";
import type { Question } from "./question-schema";
import { answered, notFound, runData, usage } from "./run-fixtures";
import { runSchema } from "./run-schema";
import { questionLine, succeeded, summaryLines } from "./summary";

const chat = vi.hoisted(() => ({
  openAnswer: vi.fn(),
  writeAnswer: vi.fn(),
}));
vi.mock("@/features/chat", () => chat);
vi.mock("@/features/usage", () => ({ configuredCostInMicros: () => 50 }));

const question = (id: string, overrides: object = {}) =>
  ({
    id,
    question: `Secret question ${id}?`,
    answerable: true,
    expectedSources: [{ document: "refund-policy.pdf", page: 1 }],
    mustInclude: ["days"],
    passage: "Secret passage",
    notes: "Secret note",
    tags: [],
    ...overrides,
  }) as Question;

const followUp = question("follow-up", {
  previousQuestion: "Secret previous question?",
});

const opened = (conversationId = "conversation-1") => ({
  ok: true,
  value: { conversationId, reservation: { costMicros: 900 } },
});
const paused = { ok: false, error: { code: "DEMO_PAUSED", message: "" } };

// What `writeAnswer` resolves with: the run data without cost and duration.
const answer = { ...answered(), costMicros: undefined, usage } as object;
const refusal = { ...notFound(), costMicros: undefined, usage } as object;
const failure = { outcome: "error", errorCode: "TIMEOUT" };

const writes = (...results: object[]) => {
  for (const result of results) {
    chat.writeAnswer.mockResolvedValueOnce(result as AnswerResult);
  }
};

const asked = () =>
  chat.openAnswer.mock.calls.map(([{ question }]) => question as string);

/** The run data as the script checks it. */
const runOf = async (...questions: Question[]) =>
  runSchema.parse({
    ...runData(),
    questions: await askQuestions(questions),
  });

beforeEach(() => {
  vi.resetAllMocks();
  chat.openAnswer.mockResolvedValue(opened());
});

describe("askQuestions", () => {
  it("asks one question after the other, each as a new evaluation", async () => {
    const steps: string[] = [];
    chat.writeAnswer.mockImplementation(async () => {
      steps.push("start");
      await Promise.resolve();
      steps.push("end");
      return answer;
    });

    const run = await runOf(question("a"), question("b"));

    expect(steps).toEqual(["start", "end", "start", "end"]);
    const [[first], [second]] = chat.openAnswer.mock.calls;
    expect(first).toEqual({
      asker: { kind: "evaluation", visitorId: expect.any(String) },
      question: "Secret question a?",
      conversationId: undefined,
    });
    expect(second.asker.visitorId).not.toBe(first.asker.visitorId);
    // No signal: the limits are those of the provider, as in production.
    expect(chat.writeAnswer.mock.calls[0]).toHaveLength(2);
    expect(run.questions[0]).toMatchObject({
      id: "a",
      review: { verdict: null },
      result: { outcome: "answered", costMicros: 50, usage },
    });
    expect(succeeded(run)).toBe(true);
  });

  it("asks the previous question first, in the same conversation", async () => {
    writes(refusal, answer);

    const run = await runOf(followUp);

    expect(asked()).toEqual([
      "Secret previous question?",
      "Secret question follow-up?",
    ]);
    const [[first], [second]] = chat.openAnswer.mock.calls;
    expect(second.conversationId).toBe("conversation-1");
    expect(second.asker).toEqual(first.asker);
    expect(run.questions[0].previousTurn).toMatchObject({
      outcome: "not_found",
      costMicros: 50,
    });
    // The tokens and cost of both turns.
    expect(summaryLines(run)).toEqual(
      expect.arrayContaining([
        "Tokens: embedding 20, input 200, output 40",
        "Cost: $0.000100",
      ]),
    );
  });

  it("does not ask after a previous question that failed", async () => {
    writes(failure, answer);

    const run = await runOf(followUp, question("next"));

    expect(asked()).toEqual([
      "Secret previous question?",
      "Secret question next?",
    ]);
    expect(run.questions[0]).toMatchObject({
      previousTurn: { outcome: "error", reservedCostMicros: 900 },
      result: { outcome: "error", errorCode: "TIMEOUT" },
    });
    expect(run.questions[1].result.outcome).toBe("answered");
    expect(succeeded(run)).toBe(false);
  });

  it("records a failed question and goes on", async () => {
    writes(failure, answer);

    const run = await runOf(question("a"), question("b"));

    expect(run.questions.map(({ result }) => result.outcome)).toEqual([
      "error",
      "answered",
    ]);
    expect(run.questions[0].result).toMatchObject({
      reservedCostMicros: 900,
    });
    expect(succeeded(run)).toBe(false);
    expect(summaryLines(run)).toContain("Run complete.");
  });

  it("records a question that throws, with no cost, and goes on", async () => {
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    chat.openAnswer.mockRejectedValueOnce(new Error("Secret question a?"));
    writes(answer);

    const run = await runOf(question("a"), question("b"));

    expect(run.questions[0].result).toMatchObject({
      outcome: "error",
      errorCode: "INTERNAL_ERROR",
      reservedCostMicros: 0,
    });
    expect(run.questions[1].result.outcome).toBe("answered");
    vi.restoreAllMocks();
  });

  it("marks the refused question and the rest as not asked", async () => {
    writes(answer);
    chat.openAnswer
      .mockResolvedValueOnce(opened())
      .mockResolvedValueOnce(paused);

    const run = await runOf(question("a"), question("b"), question("c"));

    expect(chat.openAnswer).toHaveBeenCalledTimes(2);
    expect(run.questions.map(({ result }) => result.outcome)).toEqual([
      "answered",
      "not_asked",
      "not_asked",
    ]);
    expect(succeeded(run)).toBe(false);
    expect(summaryLines(run)).toContain(
      "Run incomplete: the monthly cost cap was reached.",
    );
  });

  it("keeps the previous turn when the cap refuses its follow-up", async () => {
    writes(answer);
    chat.openAnswer
      .mockResolvedValueOnce(opened())
      .mockResolvedValueOnce(paused);

    const run = await runOf(followUp, question("next"));

    expect(chat.openAnswer).toHaveBeenCalledTimes(2);
    expect(run.questions[0].previousTurn).toMatchObject({
      outcome: "answered",
      costMicros: 50,
    });
    expect(run.questions.map(({ result }) => result.outcome)).toEqual([
      "not_asked",
      "not_asked",
    ]);
  });

  it("stops when the cap refuses a previous question", async () => {
    chat.openAnswer.mockResolvedValue(paused);

    const run = await runOf(followUp, question("next"));

    expect(chat.openAnswer).toHaveBeenCalledTimes(1);
    expect(chat.writeAnswer).not.toHaveBeenCalled();
    expect(run.questions[0].previousTurn).toBeUndefined();
    expect(run.questions.map(({ result }) => result.outcome)).toEqual([
      "not_asked",
      "not_asked",
    ]);
  });

  it("reports each question as soon as it has its result", async () => {
    writes(refusal, failure);
    const lines: string[] = [];

    await askQuestions([question("a"), question("b")], (entry) =>
      lines.push(questionLine(entry)),
    );

    expect(lines).toEqual([
      "a: not_found (no_answer), best score 0.8000",
      "b: error (TIMEOUT)",
    ]);
  });

  it("prints no text of a question, an answer or a document", async () => {
    writes(answer, refusal, answer);

    const run = await runOf(followUp, question("b"));
    const printed = [
      ...run.questions.map(questionLine),
      ...summaryLines(run),
    ].join("\n");

    expect(printed).not.toMatch(/secret|You have|Text of|couldn't/i);
  });
});
