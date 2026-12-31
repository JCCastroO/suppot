import { describe, expect, it } from "vitest";

import { computeMetrics } from "./metrics";
import {
  answerable,
  answered,
  chunk,
  failed,
  notAsked,
  notFound,
  page,
  run,
  source,
  unanswerable,
  usage,
} from "./run-fixtures";

const metrics = (...questions: object[]) => computeMetrics(run(...questions));

const of = (count: number, total: number, errors = 0, notAsked = 0) => ({
  count,
  total,
  errors,
  notAsked,
});

const twoPages = {
  expectedSources: [page(1), page(2)],
};

const failuresOf = (question: object) =>
  metrics(question).failures.flatMap(({ kinds }) => kinds);

describe("retrieval hit rate", () => {
  it("counts the answerable questions with the expected page retrieved", () => {
    const result = metrics(
      answerable("hit"),
      answerable("miss", { result: answered({ chunks: [chunk(2)] }) }),
      answerable("other-document", {
        result: answered({ chunks: [chunk(1, 0.8, "other.pdf")] }),
      }),
      unanswerable("not-counted"),
    );

    expect(result.retrieval.hits).toEqual(of(1, 3));
  });

  it("needs every page of a two-page expectation", () => {
    const result = metrics(
      answerable("both", {
        ...twoPages,
        // The continuation, which is added last with a low score.
        result: answered({ chunks: [chunk(1), chunk(3), chunk(2, 0.1)] }),
      }),
      answerable("one", {
        ...twoPages,
        result: answered({ chunks: [chunk(1)] }),
      }),
    );

    expect(result.retrieval.hits).toEqual(of(1, 2));
  });

  it("is measured when the threshold did not pass", () => {
    const result = metrics(
      answerable("a", {
        result: notFound({
          reason: "below_threshold",
          chunks: [chunk(1, 0.1)],
        }),
      }),
    );

    expect(result.retrieval.hits).toEqual(of(1, 1));
  });

  it("is measured for an error whose search finished, and only then", () => {
    const result = metrics(
      answerable("searched", { result: failed({ chunks: [chunk(1)] }) }),
      answerable("not-searched", { result: failed() }),
      answerable("not-reached", { result: notAsked }),
    );

    expect(result.retrieval.hits).toEqual(of(1, 3, 1, 1));
  });
});

describe("rank of the first expected page", () => {
  it("is its place among the chunks, and counts those at rank 1", () => {
    const result = metrics(
      answerable("first"),
      answerable("third", {
        ...twoPages,
        result: answered({ chunks: [chunk(5), chunk(6), chunk(2), chunk(1)] }),
      }),
      answerable("none", { result: answered({ chunks: [chunk(9)] }) }),
      answerable("error", { result: failed() }),
    );

    expect(result.retrieval.rows.map(({ rank }) => rank)).toEqual([
      1,
      3,
      null,
      null,
    ]);
    expect(result.retrieval.rankOne).toEqual(of(1, 4, 1));
  });
});

describe("best score", () => {
  it("is that of the first chunk, of every question, with the threshold", () => {
    const result = metrics(
      answerable("at", {
        result: answered({ chunks: [chunk(1, 0.3), chunk(2, 0.1)] }),
      }),
      unanswerable("below", { result: notFound({ chunks: [chunk(1, 0.29)] }) }),
      unanswerable("empty", { result: notFound({ chunks: [] }) }),
      unanswerable("unknown", { result: failed() }),
    );

    expect(
      result.retrieval.rows.map(({ answerable, bestScore, passed }) => [
        answerable,
        bestScore,
        passed,
      ]),
    ).toEqual([
      [true, 0.3, true],
      [false, 0.29, false],
      [false, null, false],
      [false, null, null],
    ]);
  });
});

describe("citation accuracy", () => {
  it("counts the answers that cite at least one expected page", () => {
    const result = metrics(
      answerable("one-of-two", {
        ...twoPages,
        result: answered({ sources: [source(7), source(2)] }),
      }),
      answerable("wrong-page", {
        result: answered({ sources: [source(2)] }),
      }),
      answerable("wrong-document", {
        result: answered({ sources: [source(1, "other.pdf")] }),
      }),
      answerable("refused", { result: notFound() }),
      answerable("error", { result: failed() }),
    );

    expect(result.citations).toEqual(of(1, 5, 1));
  });
});

describe("refusals", () => {
  it("counts correct ones of the unanswerable and wrong ones of the answerable, with the reason", () => {
    const result = metrics(
      answerable("answered"),
      answerable("refused", {
        result: notFound({ reason: "no_valid_citation" }),
      }),
      unanswerable("correct"),
      unanswerable("invented", { result: answered() }),
    );

    expect(result.correctRefusals).toEqual(of(1, 2));
    expect(result.wrongRefusals).toEqual(of(1, 2));
    expect(result.refused).toEqual([
      { id: "refused", reason: "no_valid_citation" },
    ]);
  });

  it("never counts an error as a refusal", () => {
    const result = metrics(
      answerable("a", { result: failed() }),
      unanswerable("b", { result: failed() }),
    );

    expect(result.wrongRefusals).toEqual(of(0, 1, 1));
    expect(result.correctRefusals).toEqual(of(0, 1, 1));
    expect(result.refused).toEqual([]);
  });
});

describe("errors and incomplete runs", () => {
  it("counts errors apart, and such a run cannot be compared", () => {
    const result = metrics(answerable("a"), unanswerable("b", { result: failed() }));

    expect(result.errors).toBe(1);
    expect(result.validForComparison).toBe(false);
  });

  it("counts questions not reached, and such a run cannot be compared", () => {
    const result = metrics(answerable("a", { result: notAsked }));

    expect(result).toMatchObject({
      errors: 0,
      notAsked: 1,
      validForComparison: false,
      failures: [],
    });
  });

  it("can compare a run with neither", () => {
    expect(metrics(answerable("a")).validForComparison).toBe(true);
  });
});

describe("mustInclude", () => {
  it("asks for a check by hand and changes no metric", () => {
    const question = (mustInclude: string[]) =>
      answerable("a", { mustInclude });
    const without = metrics(question([]));
    const missing = metrics(question(["30 DAYS", "unused"]));

    expect(missing.checkByHand).toEqual([{ id: "a", words: ["unused"] }]);
    expect({ ...missing, checkByHand: [] }).toEqual(without);
  });
});

describe("failures", () => {
  it("has none for a right answer and a right refusal", () => {
    expect(metrics(answerable("a"), unanswerable("b")).failures).toEqual([]);
  });

  it.each([
    [
      "an expected page not retrieved",
      answerable("a", {
        ...twoPages,
        result: answered({ chunks: [chunk(1)] }),
      }),
      ["expected page not retrieved"],
    ],
    [
      "an expected page not cited",
      answerable("a", { result: answered({ sources: [source(2)] }) }),
      ["expected page not cited"],
    ],
    [
      "a wrong refusal",
      answerable("a", { result: notFound() }),
      ["wrong refusal"],
    ],
    [
      "an unanswerable question answered",
      unanswerable("a", { result: answered() }),
      ["unanswerable question answered"],
    ],
    ["an error", unanswerable("a", { result: failed() }), ["error"]],
    [
      "a review of partial",
      answerable("a", { review: { verdict: "partial" } }),
      ["reviewed as partial"],
    ],
    [
      "a review of wrong",
      unanswerable("a", {
        review: { verdict: "wrong", inventsPolicy: false },
      }),
      ["reviewed as wrong"],
    ],
  ])("has %s", (_, question, kinds) => {
    expect(failuresOf(question)).toEqual(kinds);
  });
});

describe("correctness", () => {
  const reviewed = [
    answerable("a", { review: { verdict: "correct" } }),
    answerable("b", { review: { verdict: "partial" } }),
    answerable("c", { review: { verdict: "wrong" } }),
    unanswerable("d", {
      result: answered(),
      review: { verdict: "wrong", inventsPolicy: true },
    }),
    // A refusal is fixed text, which invents nothing.
    unanswerable("e", {
      review: { verdict: "correct", inventsPolicy: null },
    }),
  ];

  it("counts the verdicts and the invented policies once all are reviewed", () => {
    expect(metrics(...reviewed).correctness).toEqual({
      reviewed: true,
      correct: of(2, 5),
      partial: of(1, 5),
      wrong: of(2, 5),
      inventsPolicy: of(1, 2),
    });
  });

  it("keeps errors and unreached questions apart", () => {
    const { correctness } = metrics(
      answerable("a", { review: { verdict: "correct" } }),
      answerable("b", { result: failed() }),
      answerable("c", { result: notAsked }),
    );

    expect(correctness).toMatchObject({ correct: of(1, 3, 1, 1) });
  });

  it.each([
    ["a missing verdict", answerable("late")],
    [
      "an answer to an unanswerable question without inventsPolicy",
      unanswerable("late", {
        result: answered(),
        review: { verdict: "wrong", inventsPolicy: null },
      }),
    ],
  ])("is not reviewed with %s", (_, question) => {
    expect(metrics(reviewed[0], question).correctness).toEqual({
      reviewed: false,
      missing: ["late"],
    });
  });

  it("is not reviewed when no question has an answer", () => {
    expect(
      metrics(answerable("a", { result: failed() })).correctness,
    ).toEqual({ reviewed: false, missing: [] });
  });
});

describe("tokens and cost", () => {
  it("adds up every turn, also the previous question of a follow-up", () => {
    const { totals } = metrics(
      answerable("follow-up", {
        previousQuestion: "And shoes?",
        previousTurn: {
          outcome: "answered",
          usage,
          costMicros: 40,
          durationMs: 900,
        },
      }),
      unanswerable("b"),
    );

    expect(totals).toEqual({
      embeddingTokens: 30,
      inputTokens: 300,
      outputTokens: 60,
      costMicros: 140,
      maxCostMicros: 140,
      unknownTurns: 0,
    });
  });

  it("adds the reserved cost of an error only to the most it can be", () => {
    const { totals } = metrics(
      answerable("a"),
      answerable("b", { result: failed() }),
    );

    expect(totals).toMatchObject({
      inputTokens: 100,
      costMicros: 50,
      maxCostMicros: 950,
      unknownTurns: 1,
    });
  });

  it("counts a failed previous question once, and nothing for the unsent one", () => {
    const { totals } = metrics(
      answerable("follow-up", {
        previousQuestion: "And shoes?",
        previousTurn: {
          outcome: "error",
          errorCode: "TIMEOUT",
          reservedCostMicros: 700,
          durationMs: 900,
        },
        result: { outcome: "error", errorCode: "TIMEOUT" },
      }),
    );

    expect(totals).toMatchObject({
      costMicros: 0,
      maxCostMicros: 700,
      unknownTurns: 1,
    });
  });
});
