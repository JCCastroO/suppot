import { describe, expect, it } from "vitest";

import heldOutFile from "./held-out-questions.json";
import mainFile from "./questions.json";
import {
  answerable,
  answered,
  failed,
  notAsked,
  notFound,
  runData,
  unanswerable,
  usage,
} from "./run-fixtures";
import { parseRun, toReportJson } from "./run-schema";

const accepts = (...questions: object[]) =>
  parseRun(runData(...questions)).ok;

const message = (data: unknown) => {
  const parsed = parseRun(data);
  return parsed.ok ? "" : parsed.error.message;
};

const previousTurn = {
  outcome: "answered",
  usage,
  costMicros: 40,
  durationMs: 900,
};
const previousError = {
  outcome: "error",
  errorCode: "TIMEOUT",
  reservedCostMicros: 900,
  durationMs: 900,
};
const followUp = (overrides: object) =>
  answerable("follow-up", {
    previousQuestion: "And shoes?",
    previousTurn,
    ...overrides,
  });

describe("run data schema", () => {
  it("accepts each outcome", () => {
    expect(
      accepts(
        answerable("a"),
        answerable("b", { result: notFound() }),
        answerable("c", { result: failed() }),
        unanswerable("d", { result: notAsked }),
      ),
    ).toBe(true);
  });

  it("accepts every id of the question files", () => {
    const ids = [...mainFile, ...heldOutFile].map(({ id }) => id);

    expect(accepts(...ids.map((id) => answerable(id)))).toBe(true);
  });

  it.each(["a|b", "a b", "[a](b)", "a`", ""])(
    "rejects the id %j, which the report writes as it is",
    (id) => {
      expect(accepts(answerable(id))).toBe(false);
    },
  );

  it("rejects a duplicate id", () => {
    expect(accepts(answerable("a"), unanswerable("a"))).toBe(false);
  });

  it("accepts a previous turn, also when the question was not asked", () => {
    expect(accepts(followUp({}))).toBe(true);
    expect(accepts(followUp({ result: notAsked }))).toBe(true);
    expect(
      accepts(followUp({ result: notAsked, previousTurn: undefined })),
    ).toBe(true);
  });

  it("records a question whose previous question failed as never asked", () => {
    const result = { outcome: "error", errorCode: "TIMEOUT" };

    expect(accepts(followUp({ previousTurn: previousError, result }))).toBe(
      true,
    );
    // Neither sent nor answered, so it has nothing to reserve.
    expect(
      accepts(followUp({ previousTurn: previousError, result: failed() })),
    ).toBe(false);
    expect(
      accepts(followUp({ previousTurn: previousError, result: answered() })),
    ).toBe(false);
  });

  it.each([
    ["a reserved cost", { reservedCostMicros: undefined }],
    ["a duration", { durationMs: undefined }],
  ])("rejects a sent question that failed without %s", (_, extra) => {
    expect(accepts(answerable("a", { result: failed(extra) }))).toBe(false);
  });

  it("asks for the previous turn exactly when there is a previous question", () => {
    expect(accepts(followUp({ previousTurn: undefined }))).toBe(false);
    expect(accepts(answerable("a", { previousTurn }))).toBe(false);
  });

  it("rejects an answerable question with no expected page", () => {
    expect(accepts(answerable("a", { expectedSources: [] }))).toBe(false);
  });

  it("accepts a filled review", () => {
    expect(
      accepts(
        answerable("a", { review: { verdict: "partial" } }),
        unanswerable("b", {
          review: { verdict: "correct", inventsPolicy: false },
        }),
      ),
    ).toBe(true);
  });

  it("says which verdict is invalid and what it can be", () => {
    const data = runData(
      answerable("a"),
      answerable("refund-fee", { review: { verdict: "yes" } }),
    );

    expect(message(data)).toBe(
      'question "refund-fee", review.verdict: must be "correct", "partial", "wrong" or null',
    );
  });

  it("says when inventsPolicy is invalid", () => {
    const data = runData(
      unanswerable("gift-cards", {
        review: { verdict: "correct", inventsPolicy: "no" },
      }),
    );

    expect(message(data)).toBe(
      'question "gift-cards", review.inventsPolicy: must be true, false or null',
    );
  });

  it.each([
    ["a missing verdict", { review: {} }],
    ["a misspelled field", { review: { verdict: null, verdit: "wrong" } }],
    [
      "inventsPolicy on an answerable question",
      { review: { verdict: null, inventsPolicy: false } },
    ],
  ])("rejects %s", (_, extra) => {
    expect(accepts(answerable("a", extra))).toBe(false);
  });

  it.each([failed(), notAsked])(
    "rejects a review of a question with no answer: $outcome",
    (result) => {
      const data = runData(
        answerable("a", { result, review: { verdict: "wrong" } }),
      );

      expect(message(data)).toContain("has no answer to review");
    },
  );

  it("names the field outside the questions", () => {
    expect(message({ ...runData(), durationMs: -1 })).toContain("durationMs:");
    expect(message("text")).toContain("the file:");
  });

  it("writes JSON with the review fields, which reads back the same", () => {
    const parsed = parseRun(runData(answerable("a"), unanswerable("b")));
    if (!parsed.ok) throw new Error(parsed.error.message);

    const json = toReportJson(parsed.value);

    expect(JSON.parse(json).questions.map((q: { review: object }) => q.review))
      .toEqual([{ verdict: null }, { verdict: null, inventsPolicy: null }]);
    expect(parseRun(JSON.parse(json))).toEqual(parsed);
    expect(json.endsWith("}\n")).toBe(true);
  });
});
