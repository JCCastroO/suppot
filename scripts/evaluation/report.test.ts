import { describe, expect, it } from "vitest";

import { renderReport } from "./report";
import {
  answerable,
  answered,
  chunk,
  failed,
  notAsked,
  notFound,
  page,
  run,
  runData,
  source,
  unanswerable,
  usage,
} from "./run-fixtures";
import { parseRun, toReportJson } from "./run-schema";

const report = (...questions: object[]) => renderReport(run(...questions));

/** The text of one section, up to the next of the same or a higher level. */
function section(markdown: string, heading: string) {
  const level = heading.indexOf(" ");
  const [, after = ""] = `${markdown}\n`.split(`\n${heading}\n`);
  return after.split(new RegExp(`\n#{1,${level}} `))[0];
}

/** The lines outside fenced blocks, as CommonMark reads backtick fences. */
function outsideFences(markdown: string) {
  const outside: string[] = [];
  let fence = 0;

  for (const line of markdown.split(/\r\n|\r|\n/)) {
    const run = /^ {0,3}(`{3,})(.*)$/.exec(line);
    if (fence === 0 && run) fence = run[1].length;
    else if (fence === 0) outside.push(line);
    else if (run && run[1].length >= fence && run[2].trim() === "") fence = 0;
  }

  expect(fence, "a fence is left open").toBe(0);
  return outside.join("\n");
}

const fourteenAndSix = [
  ...Array.from({ length: 14 }, (_, index) =>
    index < 12
      ? answerable(`a-${index}`)
      : answerable(`a-${index}`, {
          result: notFound({
            reason: "below_threshold",
            chunks: [chunk(2, 0.1)],
          }),
        }),
  ),
  ...Array.from({ length: 6 }, (_, index) => unanswerable(`u-${index}`)),
];

describe("report", () => {
  it("shows every metric as a count of its total", () => {
    const markdown = report(...fourteenAndSix);

    expect(section(markdown, "## Retrieval")).toContain(
      "- Hit rate: 12 of 14",
    );
    expect(section(markdown, "## Retrieval")).toContain(
      "- First expected page at rank 1: 12 of 14",
    );
    const answers = section(markdown, "## Answers");
    expect(answers).toContain("- Citation accuracy: 12 of 14");
    expect(answers).toContain("- Correct refusals: 6 of 6");
    expect(answers).toContain("- Wrong refusals: 2 of 14");
    expect(answers).toContain("- a-12: below_threshold");
    expect(answers).toContain("- Errors: 0 of 20");
    expect(markdown).not.toContain("%");
    expect(markdown).not.toContain("Not valid for comparison");
  });

  it("marks a run with the fake provider at the top, and no other", () => {
    const data = run(answerable("a"));
    const fake = renderReport({
      ...data,
      configuration: { ...data.configuration, aiProvider: "fake" },
    });

    expect(fake).toMatch(
      /^# Evaluation report\n\n\*\*fake provider, not a measurement\*\*\n/,
    );
    expect(report(answerable("a"))).not.toContain("not a measurement");
  });

  it("says that the demo is small, so the hit rate looks high", () => {
    expect(section(report(answerable("a")), "## Retrieval")).toContain(
      "The demo documents have only 8 pages, so a search returns most of the database and the hit rate looks high.",
    );
  });

  it("shows the rank and the best score in two groups", () => {
    const retrieval = section(
      report(
        answerable("ranked", {
          result: answered({ chunks: [chunk(3, 0.9), chunk(1, 0.5)] }),
        }),
        unanswerable("low", { result: notFound({ chunks: [chunk(1, 0.2)] }) }),
        unanswerable("broken", { result: failed() }),
      ),
      "## Retrieval",
    );

    expect(retrieval).toContain("| ranked | yes | 2 |");
    expect(section(retrieval, "### Best score of answerable questions"))
      .toContain("| ranked | 0.9000 | yes |");
    const unanswered = section(
      retrieval,
      "### Best score of unanswerable questions",
    );
    expect(unanswered).toContain("| low | 0.2000 | no |");
    expect(unanswered).toContain("| broken | unknown (error) | unknown |");
  });

  it("shows the configuration, the usage per question and in total, and the duration", () => {
    const markdown = report(
      answerable("follow-up", {
        previousQuestion: "And shoes?",
        previousTurn: {
          outcome: "answered",
          usage,
          costMicros: 40,
          durationMs: 900,
        },
      }),
    );

    const configuration = section(markdown, "## Configuration");
    for (const line of [
      "Question set: questions.json",
      `Question set hash: ${"0".repeat(64)}`,
      `Git commit: ${"a".repeat(40)}`,
      "Uncommitted changes outside docs/eval/: no",
      "Document: refund-policy.pdf, pages: 2, imported at: 2026-12-30T09:00:00.000Z",
      "AI provider: openai",
      "Answer model: gpt-6-luna",
      "Reasoning effort: none",
      "Embedding model: text-embedding-3-small",
      "Prompt version: answer-1",
      "Top K: 5",
      "Minimum similarity: 0.3",
      "Maximum chunk tokens: 500",
    ]) {
      expect(configuration).toContain(line);
    }
    const cost = section(markdown, "## Tokens, cost and duration");
    expect(cost).toContain(
      "| follow-up (previous question) | 10 | 100 | 20 | $0.000040 | 0.9 s |",
    );
    expect(cost).toContain(
      "| follow-up | 10 | 100 | 20 | $0.000050 | 1.0 s |",
    );
    expect(cost).toContain(
      "- Tokens: 20 embedding, 200 input, 40 output",
    );
    expect(cost).toContain("- Cost: $0.000090");
    expect(cost).toContain("- Duration of the run: 42.0 s");
    expect(cost).not.toContain("at least");
  });

  it("shows the usage of an error as unknown and the totals as at least", () => {
    const markdown = report(
      answerable("a"),
      answerable("b", { result: failed() }),
    );

    expect(markdown).toContain("**Not valid for comparison.**");
    const cost = section(markdown, "## Tokens, cost and duration");
    expect(cost).toContain(
      "| b | unknown | unknown | unknown | unknown, at most $0.000900 | 5.0 s |",
    );
    expect(cost).toContain(
      "- Tokens: at least 10 embedding, at least 100 input, at least 20 output",
    );
    expect(cost).toContain("- Cost: at least $0.000050, at most $0.000950");
    expect(section(markdown, "## Answers")).toContain("- Errors: 1 of 2");
    expect(section(markdown, "## Answers")).toContain(
      "- Wrong refusals: 0 of 2 (1 error)",
    );
  });

  it("says that a run is incomplete, and which questions were not asked", () => {
    const markdown = report(
      answerable("a"),
      answerable("b", { result: notAsked }),
      unanswerable("c", { result: notAsked }),
    );

    expect(markdown).toContain(
      "**Incomplete run.** Questions not asked: 2 of 3 (b, c).",
    );
    expect(markdown).toContain("**Not valid for comparison.**");
    expect(section(markdown, "## Retrieval")).toContain(
      "- Hit rate: 1 of 2 (1 not asked)",
    );
    expect(section(markdown, "## Retrieval")).toContain(
      "| c | unknown (not asked) | unknown |",
    );
    expect(section(markdown, "## Tokens, cost and duration")).toContain(
      "| b | not asked | not asked | not asked | not asked | not asked |",
    );
  });

  it("shows a follow-up whose previous question failed as never asked", () => {
    const markdown = report(
      answerable("follow-up", {
        previousQuestion: "And shoes?",
        previousTurn: {
          outcome: "error",
          errorCode: "TIMEOUT",
          reservedCostMicros: 700,
          durationMs: 900,
        },
        result: { outcome: "error", errorCode: "UNAVAILABLE" },
      }),
    );

    expect(markdown).toContain(
      "| follow-up (previous question) | unknown | unknown | unknown | unknown, at most $0.000700 | 0.9 s |",
    );
    expect(markdown).toContain(
      "| follow-up | not asked | not asked | not asked | not asked | not asked |",
    );
    expect(section(markdown, "### follow-up")).toContain(
      "Outcome: error (UNAVAILABLE). The question was not asked, because the previous question failed.",
    );
  });

  it("shows a missing word as check by hand", () => {
    const markdown = report(answerable("a", { mustInclude: ["unused"] }));

    expect(section(markdown, "### Check by hand")).toContain("a");
    expect(section(markdown, "### Check by hand")).toContain("unused");
    expect(markdown).toContain("- Citation accuracy: 1 of 1");
    expect(markdown).toContain("No failures.");
  });

  it("lists for each failure the question, the pages, the outcome and the answer", () => {
    const failure = section(
      report(
        answerable("two-pages", {
          question: "What if it cannot be repaired?",
          previousQuestion: "Is it covered?",
          previousTurn: {
            outcome: "answered",
            usage,
            costMicros: 40,
            durationMs: 900,
          },
          expectedSources: [page(1), page(2)],
          result: answered({
            content: "Ask us [1].",
            sources: [source(3)],
            chunks: [chunk(3, 0.75), chunk(1, 0.5)],
          }),
        }),
      ),
      "### two-pages",
    );

    for (const text of [
      "Failed: expected page not retrieved, expected page not cited",
      "Outcome: answered",
      "Is it covered?",
      "What if it cannot be repaired?",
      "refund-policy.pdf, page 1\nrefund-policy.pdf, page 2",
      "1. refund-policy.pdf, page 3, score 0.7500\n2. refund-policy.pdf, page 1, score 0.5000",
      "Ask us [1].",
      "[1] refund-policy.pdf, page 3\nText of page 3",
    ]) {
      expect(failure).toContain(text);
    }
  });

  it("says in a failure when the search did not finish", () => {
    const failure = section(
      report(unanswerable("a", { result: failed() })),
      "### a",
    );

    expect(failure).toContain("Expected pages: none");
    expect(failure).toContain(
      "Retrieved pages: unknown, the search did not finish",
    );
    expect(failure).toContain("Answer: none");
  });

  it("shows no correctness number until reviewed", () => {
    const answers = section(
      report(
        answerable("done", { review: { verdict: "correct" } }),
        answerable("open"),
      ),
      "## Answers",
    );

    expect(answers).toContain("- Answer correctness: correctness not reviewed");
    expect(answers).toContain("Review missing for: open");
    expect(answers).not.toMatch(/(Correct|Partial|Wrong) answers|Invented/);
  });

  it("updates the verdicts and the failures from a reviewed JSON file", () => {
    const first = parseRun(
      runData(answerable("a"), unanswerable("b", { result: answered() })),
    );
    if (!first.ok) throw new Error(first.error.message);
    expect(renderReport(first.value)).toContain("correctness not reviewed");

    const file = JSON.parse(toReportJson(first.value));
    file.questions[0].review.verdict = "partial";
    file.questions[1].review = { verdict: "wrong", inventsPolicy: true };
    const second = parseRun(file);
    if (!second.ok) throw new Error(second.error.message);
    const markdown = renderReport(second.value);

    const answers = section(markdown, "## Answers");
    expect(answers).toContain("- Correct answers: 0 of 2");
    expect(answers).toContain("- Partial answers: 1 of 2");
    expect(answers).toContain("- Wrong answers: 1 of 2");
    expect(answers).toContain("- Invented policies: 1 of 1");
    expect(markdown).not.toContain("not reviewed");
    expect(section(markdown, "### a")).toContain("Failed: reviewed as partial");
    expect(section(markdown, "### b")).toContain("reviewed as wrong");
  });
});

describe("hostile text", () => {
  // Backticks, a pipe, HTML, an image, a bare URL and a heading, on lines that
  // would each be Markdown outside a fence.
  const hostile = [
    "HOSTILE ``` | a | b |",
    "````````",
    "<img src=x onerror=alert(1)> HOSTILE",
    "![HOSTILE](https://evil.example/pixel.png)",
    "https://evil.example/HOSTILE",
    "# HOSTILE heading",
    "~~~",
    "`HOSTILE",
  ].join("\n");

  const markdown = renderReport(
    run(
      answerable("a", {
        question: hostile,
        previousQuestion: `\`\`\`\r${hostile}`,
        previousTurn: {
          outcome: "answered",
          usage,
          costMicros: 40,
          durationMs: 900,
        },
        expectedSources: [page(1, hostile)],
        mustInclude: [hostile],
        result: answered({
          content: hostile,
          sources: [{ ...source(2, hostile), excerpt: `${hostile}\r\n\`\`\`` }],
          chunks: [chunk(2, 0.5, hostile)],
        }),
      }),
    ),
  );

  it("stays inside fenced blocks", () => {
    const outside = outsideFences(markdown);

    expect(markdown).toContain("HOSTILE");
    expect(outside).not.toMatch(/HOSTILE|evil|<|!\[|https?:|~~~/);
    expect(outside).toContain("## Failures");
    expect(outside).toContain("### a");
  });

  it("gets a fence longer than any run of backticks in it", () => {
    expect(markdown).toContain(`${"`".repeat(9)}text\nHOSTILE`);
  });

  it("is also fenced in the configuration", () => {
    const data = runData(answerable("a"));
    data.configuration.answerModel = hostile;
    data.configuration.questionSet = hostile;
    const parsed = parseRun(data);
    if (!parsed.ok) throw new Error(parsed.error.message);

    expect(outsideFences(renderReport(parsed.value))).not.toMatch(/HOSTILE/);
  });
});
