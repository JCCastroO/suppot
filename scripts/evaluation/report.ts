// The Markdown report of one run (spec 11, requirements 5 and 6). Pure. Every
// text of a question, an answer or a document goes in a fenced block, where it
// is neither Markdown nor a link.

import { chunksOf, computeMetrics, type Count } from "./metrics";
import type { Run, RunQuestion } from "./run-schema";

type Metrics = ReturnType<typeof computeMetrics>;
type Failure = Metrics["failures"][number];

/** A block of backticks that the text cannot close. */
function fenced(text: string): string {
  const longest = Math.max(
    2,
    ...(text.match(/`+/g) ?? []).map((backticks) => backticks.length),
  );
  const fence = "`".repeat(longest + 1);

  return `${fence}text\n${text.replace(/\r\n?/g, "\n")}\n${fence}`;
}

const labelled = (label: string, text: string) =>
  `${label}:\n\n${fenced(text)}`;

const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");

const table = (head: string[], rows: (string | number)[][]) =>
  [head, head.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.join(" | ")} |`)
    .join("\n");

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

export function counted({ count, total, errors, notAsked }: Count): string {
  const apart = [
    ...(errors > 0 ? [plural(errors, "error")] : []),
    ...(notAsked > 0 ? [`${notAsked} not asked`] : []),
  ];

  return `${count} of ${total}${apart.length > 0 ? ` (${apart.join(", ")})` : ""}`;
}

export const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(6)}`;
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const score = (similarity: number) => similarity.toFixed(4);
const yesNo = (value: boolean) => (value ? "yes" : "no");

function status({ questions }: Run, metrics: Metrics): string[] {
  const { errors, notAsked, questionCount, validForComparison } = metrics;
  if (validForComparison) return [];

  const unasked = questions
    .filter(({ result }) => result.outcome === "not_asked")
    .map(({ id }) => id);

  return [
    "**Not valid for comparison.**",
    ...(errors > 0
      ? [`Questions that ended in an error: ${errors} of ${questionCount}.`]
      : []),
    ...(notAsked > 0
      ? [
          `**Incomplete run.** Questions not asked: ${notAsked} of ${questionCount} (${unasked.join(", ")}).`,
        ]
      : []),
  ];
}

// The fake provider answers with fixed text.
const fakeWarning = ({ configuration }: Run) =>
  configuration.aiProvider === "fake"
    ? ["**fake provider, not a measurement**"]
    : [];

function configuration({ startedAt, configuration }: Run): string[] {
  const lines = [
    `Started at: ${startedAt}`,
    `Question set: ${configuration.questionSet}`,
    `Question set hash: ${configuration.questionSetHash}`,
    `Git commit: ${configuration.gitCommit}`,
    `Uncommitted changes outside docs/eval/: ${yesNo(configuration.uncommittedChanges)}`,
    `AI provider: ${configuration.aiProvider}`,
    `Answer model: ${configuration.answerModel}`,
    `Reasoning effort: ${configuration.reasoningEffort}`,
    `Embedding model: ${configuration.embeddingModel}`,
    `Prompt version: ${configuration.promptVersion}`,
    `Top K: ${configuration.topK}`,
    `Minimum similarity: ${configuration.minSimilarity}`,
    `Maximum chunk tokens: ${configuration.maxChunkTokens}`,
    ...configuration.documents.map(
      ({ name, pageCount, importedAt }) =>
        `Document: ${name}, pages: ${pageCount ?? "unknown"}, imported at: ${importedAt}`,
    ),
  ];

  return ["## Configuration", fenced(lines.join("\n"))];
}

function retrieval({ retrieval: { rows, hits, rankOne } }: Metrics): string[] {
  const unknown = (reason: string) => `unknown (${reason})`;

  const scores = (answerable: boolean) =>
    table(
      ["Question", "Best score", "Passed the threshold"],
      rows
        .filter((row) => row.answerable === answerable)
        .map(({ id, unmeasured, bestScore, passed }) => [
          id,
          unmeasured
            ? unknown(unmeasured)
            : bestScore === null
              ? "no chunks"
              : score(bestScore),
          passed === null ? "unknown" : yesNo(passed),
        ]),
    );

  return [
    "## Retrieval",
    "The demo documents have only 8 pages, so a search returns most of the database and the hit rate looks high. The rank of the first expected page shows more.",
    list([
      `Hit rate: ${counted(hits)}`,
      `First expected page at rank 1: ${counted(rankOne)}`,
    ]),
    "### Rank of the first expected page",
    table(
      ["Question", "All expected pages retrieved", "Rank"],
      rows
        .filter((row) => row.answerable)
        .map(({ id, unmeasured, hit, rank }) =>
          unmeasured
            ? [id, unknown(unmeasured), "unknown"]
            : [id, yesNo(hit), rank ?? "not retrieved"],
        ),
    ),
    "### Best score of answerable questions",
    scores(true),
    "### Best score of unanswerable questions",
    scores(false),
  ];
}

function correctnessItems({ correctness }: Metrics): string[] {
  if (!correctness.reviewed) {
    return ["Answer correctness: correctness not reviewed"];
  }

  return [
    `Correct answers: ${counted(correctness.correct)}`,
    `Partial answers: ${counted(correctness.partial)}`,
    `Wrong answers: ${counted(correctness.wrong)}`,
    `Invented policies: ${counted(correctness.inventsPolicy)}`,
  ];
}

function answers(metrics: Metrics): string[] {
  const { citations, correctRefusals, wrongRefusals, refused } = metrics;
  const missing = metrics.correctness.reviewed
    ? []
    : metrics.correctness.missing;

  return [
    "## Answers",
    list([
      `Citation accuracy: ${counted(citations)}`,
      `Correct refusals: ${counted(correctRefusals)}`,
      `Wrong refusals: ${counted(wrongRefusals)}`,
      `Errors: ${metrics.errors} of ${metrics.questionCount}`,
      ...correctnessItems(metrics),
    ]),
    ...(missing.length > 0 ? [`Review missing for: ${missing.join(", ")}`] : []),
    ...(refused.length > 0
      ? [
          "Wrong refusals and their reasons:",
          list(refused.map(({ id, reason }) => `${id}: ${reason}`)),
        ]
      : []),
    ...(metrics.checkByHand.length > 0
      ? [
          "### Check by hand",
          "These answers lack a word of `mustInclude`. They may still be right, and no metric changes.",
          ...metrics.checkByHand.map(({ id, words }) =>
            labelled(id, words.join("\n")),
          ),
        ]
      : []),
  ];
}

type Turn = NonNullable<RunQuestion["previousTurn"]> | RunQuestion["result"];

function usageRow(name: string, turn: Turn): string[] {
  // Also a question that was never sent, because the previous one failed.
  if (
    turn.outcome === "not_asked" ||
    (turn.outcome === "error" && turn.reservedCostMicros === undefined)
  ) {
    return [name, ...Array<string>(5).fill("not asked")];
  }
  if (turn.outcome === "error") {
    return [
      name,
      "unknown",
      "unknown",
      "unknown",
      `unknown, at most ${dollars(turn.reservedCostMicros!)}`,
      seconds(turn.durationMs!),
    ];
  }

  const { usage, costMicros, durationMs } = turn;
  return [
    name,
    String(usage.embeddingTokens),
    String(usage.inputTokens),
    String(usage.outputTokens),
    dollars(costMicros),
    seconds(durationMs),
  ];
}

function usage({ questions, durationMs }: Run, { totals }: Metrics): string[] {
  const rows = questions.flatMap(({ id, previousTurn, result }) => [
    ...(previousTurn
      ? [usageRow(`${id} (previous question)`, previousTurn)]
      : []),
    usageRow(id, result),
  ]);
  const unknown = totals.unknownTurns > 0;
  const atLeast = unknown ? "at least " : "";
  const atMost = unknown ? `, at most ${dollars(totals.maxCostMicros)}` : "";

  return [
    "## Tokens, cost and duration",
    table(
      [
        "Question",
        "Embedding tokens",
        "Input tokens",
        "Output tokens",
        "Cost",
        "Duration",
      ],
      rows,
    ),
    list([
      `Tokens: ${atLeast}${totals.embeddingTokens} embedding, ${atLeast}${totals.inputTokens} input, ${atLeast}${totals.outputTokens} output`,
      `Cost: ${atLeast}${dollars(totals.costMicros)}${atMost}`,
      `Duration of the run: ${seconds(durationMs)}`,
    ]),
  ];
}

function outcomeOf({ result, previousTurn }: RunQuestion): string {
  if (result.outcome === "not_found") {
    return `Outcome: not_found (${result.reason})`;
  }
  if (result.outcome !== "error") return `Outcome: ${result.outcome}`;

  const unsent =
    previousTurn?.outcome === "error"
      ? ". The question was not asked, because the previous question failed."
      : "";
  return `Outcome: error (${result.errorCode})${unsent}`;
}

function retrievedPages(question: RunQuestion): string {
  const chunks = chunksOf(question);
  if (!chunks) {
    return question.previousTurn?.outcome === "error"
      ? "Retrieved pages: none, the question was not asked"
      : "Retrieved pages: unknown, the search did not finish";
  }
  if (chunks.length === 0) return "Retrieved pages: none";

  return labelled(
    "Retrieved pages",
    chunks
      .map(
        ({ documentName, page, similarity }, index) =>
          `${index + 1}. ${documentName}, page ${page}, score ${score(similarity)}`,
      )
      .join("\n"),
  );
}

function failure({ id, question, kinds }: Failure): string[] {
  const { previousQuestion, expectedSources, result } = question;

  return [
    `### ${id}`,
    `Failed: ${kinds.join(", ")}`,
    outcomeOf(question),
    ...(previousQuestion === undefined
      ? []
      : [labelled("Previous question (not scored)", previousQuestion)]),
    labelled("Question", question.question),
    expectedSources.length === 0
      ? "Expected pages: none"
      : labelled(
          "Expected pages",
          expectedSources
            .map(({ document, page }) => `${document}, page ${page}`)
            .join("\n"),
        ),
    retrievedPages(question),
    result.outcome === "answered" || result.outcome === "not_found"
      ? labelled("Answer", result.content)
      : "Answer: none",
    ...(result.outcome === "answered"
      ? result.sources.map(({ citationNumber, documentName, page, excerpt }) =>
          labelled(
            "Cited excerpt",
            `[${citationNumber}] ${documentName}, page ${page}\n${excerpt}`,
          ),
        )
      : []),
  ];
}

export function renderReport(run: Run): string {
  const metrics = computeMetrics(run);
  const blocks = [
    "# Evaluation report",
    ...fakeWarning(run),
    ...status(run, metrics),
    ...configuration(run),
    ...retrieval(metrics),
    ...answers(metrics),
    ...usage(run, metrics),
    "## Failures",
    ...(metrics.failures.length > 0
      ? metrics.failures.flatMap(failure)
      : ["No failures."]),
  ];

  return `${blocks.join("\n\n")}\n`;
}
