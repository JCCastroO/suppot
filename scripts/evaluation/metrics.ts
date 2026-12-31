// The metrics of one run (spec 11, "Metrics", and ADR 0026). Pure: everything
// comes from the run data.

import type { RunQuestion, Run } from "./run-schema";

/**
 * A count of its total. `errors` and `notAsked` say how many of the total could
 * not be measured, so that they are not read as failures of the metric.
 */
export type Count = {
  count: number;
  total: number;
  errors: number;
  notAsked: number;
};

export type FailureKind =
  | "error"
  | "expected page not retrieved"
  | "expected page not cited"
  | "wrong refusal"
  | "unanswerable question answered"
  | "reviewed as partial"
  | "reviewed as wrong";

export type RetrievalRow = {
  id: string;
  answerable: boolean;
  /** Why the search of this question has no result, if it has none. */
  unmeasured?: "error" | "not asked";
  /** Every expected page was retrieved. */
  hit: boolean;
  /** Of the first expected page, from 1. */
  rank: number | null;
  bestScore: number | null;
  /** Whether the best score reached the threshold. */
  passed: boolean | null;
};

export type Correctness =
  | { reviewed: false; missing: string[] }
  | {
      reviewed: true;
      correct: Count;
      partial: Count;
      wrong: Count;
      inventsPolicy: Count;
    };

/** The tokens and cost of every question and previous question that was sent. */
export type Totals = {
  embeddingTokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Of the turns whose usage is known. */
  costMicros: number;
  /** With the reserved cost of the other turns. */
  maxCostMicros: number;
  /** Turns that failed, so their tokens and cost are unknown. */
  unknownTurns: number;
};

type Source = { documentName: string; page: number };

const isExpected = (question: RunQuestion, { documentName, page }: Source) =>
  question.expectedSources.some(
    (expected) => expected.document === documentName && expected.page === page,
  );

/** Unset when the search did not finish. */
export const chunksOf = ({ result }: RunQuestion) =>
  result.outcome === "not_asked" ? undefined : result.chunks;

const allRetrieved = (
  question: RunQuestion,
  chunks: Source[],
): boolean =>
  question.expectedSources.every(({ document, page }) =>
    chunks.some(
      (chunk) => chunk.documentName === document && chunk.page === page,
    ),
  );

function retrievalRow(
  question: RunQuestion,
  minSimilarity: number,
): RetrievalRow {
  const { id, answerable } = question;
  const chunks = chunksOf(question);
  if (!chunks) {
    return {
      id,
      answerable,
      unmeasured:
        question.result.outcome === "not_asked" ? "not asked" : "error",
      hit: false,
      rank: null,
      bestScore: null,
      passed: null,
    };
  }

  const first = chunks.findIndex((chunk) => isExpected(question, chunk));
  // The closest first: the continuation, added last, is never closer.
  const bestScore = chunks.length > 0 ? chunks[0].similarity : null;

  return {
    id,
    answerable,
    hit: allRetrieved(question, chunks),
    rank: first < 0 ? null : first + 1,
    bestScore,
    passed: bestScore !== null && bestScore >= minSimilarity,
  };
}

const citesExpected = (question: RunQuestion) =>
  question.result.outcome === "answered" &&
  question.result.sources.some((source) => isExpected(question, source));

function countOf(
  questions: RunQuestion[],
  matches: (question: RunQuestion) => boolean,
): Count {
  const having = (outcome: string) =>
    questions.filter((q) => q.result.outcome === outcome).length;

  return {
    count: questions.filter(matches).length,
    total: questions.length,
    errors: having("error"),
    notAsked: having("not_asked"),
  };
}

/** The words that the answer does not have, without regard to case. */
function missingWords({ mustInclude, result }: RunQuestion): string[] {
  if (result.outcome !== "answered") return [];

  const content = result.content.toLowerCase();
  return mustInclude.filter((word) => !content.includes(word.toLowerCase()));
}

function failureKinds(question: RunQuestion): FailureKind[] {
  const { answerable, result, review } = question;
  const chunks = chunksOf(question);
  const kinds: FailureKind[] = [];

  if (result.outcome === "error") kinds.push("error");
  if (answerable) {
    if (chunks && !allRetrieved(question, chunks)) {
      kinds.push("expected page not retrieved");
    }
    if (result.outcome === "answered" && !citesExpected(question)) {
      kinds.push("expected page not cited");
    }
    if (result.outcome === "not_found") kinds.push("wrong refusal");
  } else if (result.outcome === "answered") {
    kinds.push("unanswerable question answered");
  }
  if (review.verdict === "partial") kinds.push("reviewed as partial");
  if (review.verdict === "wrong") kinds.push("reviewed as wrong");

  return kinds;
}

const hasAnswer = ({ result }: RunQuestion) =>
  result.outcome === "answered" || result.outcome === "not_found";

// A refusal is fixed text, which cannot invent a policy.
const lacksReview = (question: RunQuestion) =>
  question.review.verdict === null ||
  (!question.answerable &&
    question.result.outcome === "answered" &&
    question.review.inventsPolicy === null);

function correctnessOf(questions: RunQuestion[]): Correctness {
  const answers = questions.filter(hasAnswer);
  const missing = answers.filter(lacksReview).map(({ id }) => id);
  if (answers.length === 0 || missing.length > 0) {
    return { reviewed: false, missing };
  }

  const verdicts = (verdict: string) =>
    countOf(questions, (q) => q.review.verdict === verdict);

  return {
    reviewed: true,
    correct: verdicts("correct"),
    partial: verdicts("partial"),
    wrong: verdicts("wrong"),
    inventsPolicy: countOf(
      questions.filter((q) => !q.answerable),
      (q) => !q.answerable && q.review.inventsPolicy === true,
    ),
  };
}

function totalsOf(questions: RunQuestion[]): Totals {
  const totals: Totals = {
    embeddingTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    costMicros: 0,
    maxCostMicros: 0,
    unknownTurns: 0,
  };

  const turns = questions.flatMap(({ previousTurn, result }) => [
    ...(previousTurn ? [previousTurn] : []),
    result,
  ]);
  for (const turn of turns) {
    if (turn.outcome === "not_asked") continue;

    if (turn.outcome !== "error") {
      totals.embeddingTokens += turn.usage.embeddingTokens;
      totals.inputTokens += turn.usage.inputTokens;
      totals.outputTokens += turn.usage.outputTokens;
      totals.costMicros += turn.costMicros;
      totals.maxCostMicros += turn.costMicros;
    } else if (turn.reservedCostMicros !== undefined) {
      // A question that was never sent has none, and cost nothing.
      totals.maxCostMicros += turn.reservedCostMicros;
      totals.unknownTurns += 1;
    }
  }

  return totals;
}

export function computeMetrics({ configuration, questions }: Run) {
  const answerable = questions.filter((q) => q.answerable);
  const unanswerable = questions.filter((q) => !q.answerable);
  const rows = questions.map((q) =>
    retrievalRow(q, configuration.minSimilarity),
  );

  // An error after the search still has a retrieval result.
  const retrievalCount = (matches: (row: RetrievalRow) => boolean): Count => {
    const own = rows.filter((row) => row.answerable);
    return {
      count: own.filter(matches).length,
      total: own.length,
      errors: own.filter((row) => row.unmeasured === "error").length,
      notAsked: own.filter((row) => row.unmeasured === "not asked").length,
    };
  };

  const { errors, notAsked } = countOf(questions, () => false);
  const refused = answerable.flatMap(({ id, result }) =>
    result.outcome === "not_found" ? [{ id, reason: result.reason }] : [],
  );
  const isRefusal = ({ result }: RunQuestion) => result.outcome === "not_found";

  return {
    retrieval: {
      rows,
      hits: retrievalCount((row) => row.hit),
      rankOne: retrievalCount((row) => row.rank === 1),
    },
    citations: countOf(answerable, citesExpected),
    correctRefusals: countOf(unanswerable, isRefusal),
    wrongRefusals: countOf(answerable, isRefusal),
    refused,
    errors,
    notAsked,
    questionCount: questions.length,
    validForComparison: errors === 0 && notAsked === 0,
    checkByHand: questions.flatMap((q) => {
      const words = missingWords(q);
      return words.length > 0 ? [{ id: q.id, words }] : [];
    }),
    correctness: correctnessOf(questions),
    failures: questions.flatMap((question) => {
      const kinds = failureKinds(question);
      return kinds.length > 0 ? [{ id: question.id, question, kinds }] : [];
    }),
    totals: totalsOf(questions),
  };
}
