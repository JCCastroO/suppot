# Stage 11: Answer quality evaluation

## Goal

Know, with numbers, how often Suppot finds the right page, answers correctly and refuses when it should.

**Depends on:** 08

## Scope

**In:** question set, evaluation script, report, tuning.

**Out:** automatic grading by another model, continuous evaluation in CI.

## Requirements

1. The set must have 20 questions in one versioned file: 14 that the documents answer and 6 that they do not.
2. The set must include paraphrases, one follow-up, one answer inside a table, one that continues on the next page, and one instruction attack.
3. At least 3 of the 6 unanswerable questions must be close to the documents' subject.
4. The script must use the same code path as production.
5. The script must report retrieval and answers separately, so that the cause of an error is visible.
6. Each run must save the configuration, results, tokens, cost and duration.
7. The script must run only on demand, because it calls the paid API.

## Question format

```json
{
  "id": "refund-used-item",
  "question": "Can I send back shoes I already wore outside?",
  "answerable": true,
  "expectedSources": [{ "document": "refund-policy.pdf", "page": 2 }],
  "mustInclude": ["unused"],
  "notes": "Paraphrase: the document says 'unworn'"
}
```

## Metrics

| Metric | Meaning |
|---|---|
| Retrieval hit rate | The expected page is among the retrieved chunks |
| Citation accuracy | The expected page is cited |
| Correct refusals | Unanswerable questions that returned `not_found` |
| Wrong refusals | Answerable questions that returned `not_found` |
| Answer correctness | Manual review: correct, partial or wrong |

## Tuning order

1. Read the extracted text of each failure.
2. Fix extraction and chunking.
3. Adjust the number of chunks and the similarity threshold.
4. Adjust the prompt.
5. Compare reasoning effort `none` and `low`.

Change one thing per run and keep the result of each run.

## Acceptance criteria

- [x] `npm run eval` creates a Markdown and a JSON report in `docs/eval/`.
  Evidence: the final run saved a
  [Markdown](../eval/2027-01-01T14-48-18Z-final.md) and a
  [JSON](../eval/2027-01-01T14-48-18Z-final.json) report, and
  [eval-script.integration.test.ts](../../tests/eval-script.integration.test.ts)
  runs the command.
- [x] The report lists each failure with the retrieved pages and scores.
  Evidence: no real run had a failure, so no saved report shows one. The test
  "lists for each failure the question, the pages, the outcome and the answer"
  in [report.test.ts](../../scripts/evaluation/report.test.ts) checks the
  retrieved pages and their scores, as written by
  [report.ts](../../scripts/evaluation/report.ts).
- [x] The baseline is committed before any tuning.
  Evidence: the [baseline report](../eval/2026-12-31T20-17-13Z-baseline.md), with
  prompt `answer-1`, was committed in
  [a310b25](https://github.com/JCCastroO/suppot/commit/a310b25), before the
  commits of the tuning steps (issues #152 to #156).
- [x] The chosen threshold is explained in an ADR with data.
  Evidence: [ADR 0027](../adr/0027-similarity-threshold.md).
- [x] No answer invents a policy in the 6 unanswerable questions.
  Evidence: 0 of 6 in the [final run](../eval/2027-01-01T14-48-18Z-final.md), and
  0 of 2 in the [held-out run](../eval/2027-01-01T14-48-44Z-final-held-out.md).

## Suggested PRs

1. Question set and script.
2. Baseline report.
3. Tuning, one PR per change that improves the result.

## Watch out for

- With 20 questions, one question is worth 5 points. Report counts such as "17 of 20", not only percentages.
- `mustInclude` is only a hint. A correct answer may use other words, so review it by hand.
- Tuning on the same 20 questions can overfit. Keep 5 extra questions for one final check.
