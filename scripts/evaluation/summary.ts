// What the evaluation prints (spec 11): ids, counts, outcomes, reasons and
// scores, never the text of a question, an answer or a document.

import { chunksOf, computeMetrics } from "./metrics";
import { counted, dollars, seconds } from "./report";
import type { Run, RunQuestion } from "./run-schema";

function outcomeOf({ result }: RunQuestion): string {
  if (result.outcome === "not_found") return `not_found (${result.reason})`;
  if (result.outcome === "error") return `error (${result.errorCode})`;
  return result.outcome === "not_asked" ? "not asked" : result.outcome;
}

export function questionLine(question: RunQuestion): string {
  // The closest chunk is the first.
  const best = chunksOf(question)?.[0]?.similarity;
  const score = best === undefined ? "" : `, best score ${best.toFixed(4)}`;

  return `${question.id}: ${outcomeOf(question)}${score}`;
}

/** Whether every question was asked and has an answer or a refusal. */
export function succeeded({ questions }: Run): boolean {
  return questions.every(
    ({ result }) =>
      result.outcome === "answered" || result.outcome === "not_found",
  );
}

export function summaryLines(run: Run): string[] {
  const metrics = computeMetrics(run);
  const { totals, notAsked } = metrics;
  const outcomes = (outcome: string) =>
    run.questions.filter(({ result }) => result.outcome === outcome).length;
  const unknown =
    totals.unknownTurns > 0
      ? ` known, at most ${dollars(totals.maxCostMicros)} (turns of unknown usage: ${totals.unknownTurns})`
      : "";

  return [
    `Questions: ${metrics.questionCount}. Answered: ${outcomes("answered")}, not found: ${outcomes("not_found")}, errors: ${metrics.errors}, not asked: ${notAsked}.`,
    `Retrieval hits: ${counted(metrics.retrieval.hits)}`,
    `Expected page cited: ${counted(metrics.citations)}`,
    `Correct refusals: ${counted(metrics.correctRefusals)}`,
    `Wrong refusals: ${counted(metrics.wrongRefusals)}`,
    `Tokens: embedding ${totals.embeddingTokens}, input ${totals.inputTokens}, output ${totals.outputTokens}`,
    `Cost: ${dollars(totals.costMicros)}${unknown}`,
    `Duration: ${seconds(run.durationMs)}`,
    notAsked > 0
      ? "Run incomplete: the monthly cost cap was reached."
      : "Run complete.",
  ];
}
