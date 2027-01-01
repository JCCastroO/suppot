# Evaluation

`npm run eval` asks the questions of the evaluation through the production code
([spec 11](../specs/11-answer-quality.md),
[ADR 0026](../adr/0026-running-the-evaluation-through-the-chat-feature.md)) and
saves the report of the run here.

**Each run pays for its calls**, and so does each import, unless `AI_PROVIDER`
is `fake`.

## Steps of a run

1. Start from an empty local database. `docker compose down -v` **deletes all
   the data** of the local one, and `npm run db:up` starts it again. In
   `.env.local`, `DATABASE_URL` and `DATABASE_URL_DIRECT` must both name the
   local database.
2. Apply the migrations: `npm run db:migrate`.
3. Set `AI_PROVIDER` in `.env.local`: `openai`, with `OPENAI_API_KEY`, to
   measure, or `fake` to try the steps.
4. Import the four PDFs, and no other:

   ```
   npm run ingest -- fixtures/account-help.pdf
   npm run ingest -- fixtures/refund-policy.pdf
   npm run ingest -- fixtures/shipping-policy.pdf
   npm run ingest -- fixtures/warranty-policy.pdf
   ```

5. Commit your changes, so that the report names the code that it measured.
6. Run `npm run eval -- --label baseline`, with a label that says what this run
   tries.
7. Review the JSON file by hand (below).
8. Render the Markdown again from the reviewed file:

   ```
   npm run eval -- --render docs/eval/<name>.json
   ```

**Import again after any change to chunking or provider**, from step 1. The
documents keep the chunks and embeddings of their import, and the run does not
check which code or provider made them.

## The files of a run

Each run writes `<date>T<time>Z-<label>.json` and `.md`, with the time in UTC.
It never overwrites a file: a name that is taken gets a number.

A report says so when its run is not valid for comparison: a question ended in
an error, or the run stopped at the monthly cost cap and is incomplete. A run
with the fake provider is marked "fake provider, not a measurement".

## Manual review

In the JSON file, fill in the `review` of each question whose result is
`answered` or `not_found`:

- `verdict`: `"correct"`, `"partial"` or `"wrong"`.
- `inventsPolicy`, on unanswerable questions: `true` if the answer states a
  policy that the documents do not have, else `false`. A refusal needs none.

A correct answer in other words than `mustInclude` is marked `"correct"`.

A question with an error, or that was not asked, keeps `null`. Change nothing
else. Until every answer is reviewed, the report says that correctness is not
reviewed.

Rendering needs no database, key or setting. It replaces only the Markdown file
beside the JSON file.

## Options

Options go after `--`, as in `npm run eval -- --held-out`. Without it, npm
keeps them. The command sees that for the options below, prints how to use it
and runs nothing. npm 12 also refuses other options itself, but on npm 11 a
misspelled option without `--` **starts a normal run**.

| Option | Effect |
|---|---|
| `--label <label>` | Ends the file names: lower-case words joined by hyphens, at most 50 characters. Without it, `questions` or `held-out` |
| `--held-out` | Asks `held-out-questions.json` instead. Keep it for one final check, after the tuning |
| `--render <file.json>` | Renders the Markdown of a report again, and asks nothing |

After `--`, any other option or argument prints how to use the command, and
nothing runs.

## Adopting a change

A change is adopted only if no answer invents a policy, if correct answers,
correct refusals and wrong refusals get no worse, and if at least one of them
gets better. Hit rate and citation accuracy break ties. The winning change is
run a second time before it is adopted, because a difference of one question may
be chance.

## Run log

| Report | The one thing changed | Counts | Cost | Duration | Decision |
|---|---|---|---|---|---|
| [baseline](2026-12-31T20-17-13Z-baseline.md) | Nothing | Retrieval hits 14 of 14, expected page cited 14 of 14, correct refusals 6 of 6, wrong refusals 0 of 14, correct answers 20 of 20 (14 answers, 6 refusals), invented policies 0 of 6 | $0.003697 | 23.6 s | Baseline for the next runs |
| [top-k-3](2027-01-01T13-04-13Z-top-k-3.md) | `RETRIEVAL_TOP_K` 3 instead of 5 | Retrieval hits 14 of 14, expected page cited 14 of 14, correct refusals 6 of 6, wrong refusals 0 of 14, correct answers 20 of 20 (14 answers, 6 refusals), invented policies 0 of 6 | $0.002454 | 20.6 s | Rejected: the default stays 5 |
| [plain-text](2027-01-01T13-42-47Z-plain-text.md) | Prompt `answer-2` instead of `answer-1` | Retrieval hits 14 of 14, expected page cited 14 of 14, correct refusals 6 of 6, wrong refusals 0 of 14, correct answers 20 of 20 (14 answers, 6 refusals), invented policies 0 of 6 | $0.003737 | 22.8 s | Adopted, by an [exception](#answer-prompt-plain-text) for this change |
| [plain-text-confirmation](2027-01-01T13-43-25Z-plain-text-confirmation.md) | Nothing: the second run of `answer-2` | Retrieval hits 14 of 14, expected page cited 14 of 14, correct refusals 6 of 6, wrong refusals 0 of 14, correct answers 20 of 20 (14 answers, 6 refusals), invented policies 0 of 6 | $0.003734 | 21.0 s | Confirms `answer-2` |
| [reasoning-low](2027-01-01T14-25-52Z-reasoning-low.md) | `OPENAI_REASONING_EFFORT` `low` instead of `none` | Retrieval hits 14 of 14, expected page cited 14 of 14, correct refusals 6 of 6, wrong refusals 0 of 14, correct answers 20 of 20 (14 answers, 6 refusals), invented policies 0 of 6 | $0.003736 | 23.1 s | [Rejected](#reasoning-effort-trying-low-instead-of-none): the default stays `none` |
| [final](2027-01-01T14-48-18Z-final.md) | Nothing: the final check of the 20 questions | Retrieval hits 14 of 14, expected page cited 14 of 14, correct refusals 6 of 6, wrong refusals 0 of 14, correct answers 20 of 20 (14 answers, 6 refusals), invented policies 0 of 6 | $0.003736 | 23.1 s | [Final configuration](#final-check-the-20-questions-and-the-5-held-out-ones) |
| [final-held-out](2027-01-01T14-48-44Z-final-held-out.md) | Nothing: the 5 held-out questions, counted apart | Retrieval hits 3 of 3, expected page cited 3 of 3, correct refusals 2 of 2, wrong refusals 0 of 3, correct answers 5 of 5 (3 answers, 2 refusals), invented policies 0 of 2 | $0.000743 | 4.6 s | [Held-out result](#final-check-the-20-questions-and-the-5-held-out-ones). Nothing tuned after it |

### Extraction and chunking after the baseline

The baseline has no failures, so steps 1 and 2 of the tuning order in spec 11
changed no code, and no new run was made (issue #152).

- The [report](2026-12-31T20-17-13Z-baseline.json) saves the stored text of the
  retrieved chunks: 100 of them, covering all 8 pages.
- Extraction and chunking of the four PDFs, run again without a database, give
  the same text. The code and the PDFs had not changed since the commit of the
  run.
- Each page is one chunk, of 180 to 419 tokens, and no footer is left in it.
- The table of `shipping-policy.pdf` keeps its header and its rows, one on each
  line, in the same chunk.
- The sentence that continues on page 2 of `warranty-policy.pdf` is cut at the
  page break, because a chunk never spans two pages. Both pages were retrieved.

`refund-fee-abroad` and `refund-damaged-item` have the expected page at rank 2.
That is not a failure: the page was retrieved and cited. The page at rank 1 also
speaks of returns or faulty products, and scores 0.0015 and 0.0118 higher.
Whether other chunks would change the order was not tested.

### Number of chunks: trying 3 instead of 5

Written before the run (issue #153). The one thing changed is
`RETRIEVAL_TOP_K`, from 5 to 3.

**Reason.** The [baseline](2026-12-31T20-17-13Z-baseline.md) has no retrieval
failure, so a lower K is tried to save cost. Every expected page is at rank 1 or
2, and so is every cited page. The expected page at rank 2 is that of
`refund-fee-abroad` and `refund-damaged-item`, and page 1 for
`warranty-no-repair-no-replacement`, whose two expected pages are at ranks 1 and
2. A K of 2 would leave no margin; 3 leaves one chunk.

**Size of the database.** The four PDFs give 8 chunks, one per page. A K of 5
returns 5 of them (62.5%), and a K of 3 returns 3 (37.5%). The search also adds
the first chunk of the next page when the best match is the last chunk of its
page, so a K of 3 can return 4 chunks (50%). A K of 5 could return 6 in the same
way, but in the baseline each of the 20 questions got exactly 5.

**Expected.** Fewer input tokens and a lower cost. The baseline used 33,996
input tokens, cost $0.003697 and took 23.6 s.

**Caveat.** With so few chunks, a higher K cannot show much, so the lower K is
the useful experiment. But a K chosen here may be too low for a real company
with more documents.

**How it will be decided.** The run is reviewed by hand, and its counts, tokens,
cost and duration are compared with those of the baseline. The rule in
[Adopting a change](#adopting-a-change) asks that at least one of the counts
gets better, which cannot happen after a perfect baseline. Issue #153 says that
a lower number of chunks becomes the default only if no question gets worse.
Otherwise the default stays 5. No answer of an adopted run may invent a policy.

**Result: rejected.** The default stays 5, and no code changed. Compared with the
baseline, the last adopted run:

| | Baseline, K of 5 | K of 3 |
|---|---|---|
| Counts | See the run log | The same |
| Input tokens | 33,996 | 21,623 (36% fewer) |
| Output tokens | 563 | 552 |
| Embedding tokens | 280 | 280 |
| Cost | $0.003697 | $0.002454 (34% less) |
| Duration | 23.6 s | 20.6 s |

- No question got worse, so the condition of issue #153 was met. That condition
  allows a lower default, but does not require it.
- No count got better either, so the rule in
  [Adopting a change](#adopting-a-change) was not met.
- The saving is about $0.00006 per question. It does not outweigh the risk in the
  caveat above: 3 chunks may be too few for a company with more documents.
- Each of the 20 questions got exactly 3 of the 8 chunks (37.5%). The chosen K of 5
  returns 5 of them (62.5%).
- The documents were imported again for this run, with the same code. As the
  change was rejected, there was no second run.

### Similarity threshold: no run

`RETRIEVAL_MIN_SIMILARITY` stays at 0.3, and no run was made for it (issue
#154). A report saves the best score of each question, even below the threshold,
so the [baseline](2026-12-31T20-17-13Z-baseline.md) is enough to count what other
values would block. No count can get better than in the baseline, so no other
value could meet the rule in [Adopting a change](#adopting-a-change). The scores
and the reasons are in [ADR 0027](../adr/0027-similarity-threshold.md).

### Answer prompt: plain text

Written before the run (issue #155). The one thing changed is the answer prompt,
from `answer-1` to `answer-2`, which adds one rule: "Write plain text, with no
Markdown such as bold, headings or links. Numbered steps are fine."

**Failure that the prompt could cause.** Some answers contain Markdown bold, such
as `**Sign in**`: `account-password-reset` in the
[baseline](2026-12-31T20-17-13Z-baseline.md), and `account-password-reset` and
`account-delete` in the rejected [top-k-3 run](2027-01-01T13-04-13Z-top-k-3.md).
The chat shows an answer as plain text
([answer-text.tsx](../../src/features/chat/ui/answer-text.tsx)), so a visitor
sees the asterisks. The `answer-1` prompt does not ask for plain text. No count
of the run log measures this, and these answers are marked "correct". No other
failure that the prompt could cause is left.

**Expected.** No answer has Markdown, and every count stays as in the baseline.
The rule is sent with every question, so there are a few more input tokens.

**How it will be decided.** The run is reviewed by hand and compared with the
baseline, the last adopted run. The rule in
[Adopting a change](#adopting-a-change) asks that at least one of the counts
gets better, which cannot happen after a perfect baseline. The owner of the
project made an exception for this change only, on 2027-01-01 (issue #155). It
is adopted if:

- no answer has Markdown; numbered steps, one on each line, are not counted,
- no count gets worse,
- no answer invents a policy,
- and a second run confirms it.

Otherwise it is rejected, and the prompt is not merged.

**Result: adopted.** The prompt is now `answer-2`. Compared with the baseline:

| | Baseline, `answer-1` | `answer-2` | `answer-2`, second run |
|---|---|---|---|
| Answers with Markdown | 1 of 20 | 0 of 20 | 0 of 20 |
| Counts | See the run log | The same | The same |
| Input tokens | 33,996 | 34,439 | 34,433 |
| Output tokens | 563 | 552 | 548 |
| Cost | $0.003697 | $0.003737 | $0.003734 |
| Duration | 23.6 s | 22.8 s | 21.0 s |

- All four conditions of the exception were met.
- An AI compared the answers with the documents and recommended "correct" for all
  20 in both runs. The owner of the project confirmed the verdicts, and that
  numbered steps do not count as Markdown.
- `refund-fee-abroad` and `warranty-coverage` were judged as in the baseline. The
  first speaks of returns from outside the United States, and the policy of
  orders delivered to other countries. The second does not say that only the
  company's own brand is covered.
- The four PDFs were imported once, into an empty database, for both runs.
- Two runs of 20 questions do not prove that the model never writes Markdown.

### Reasoning effort: trying `low` instead of `none`

Written before the run (issue #156). The one thing changed is
`OPENAI_REASONING_EFFORT`, from `none` to `low`, set in the environment of the
run only. This is step 5 of the tuning order in spec 11.

**Reason.** Step 5 compares the two values. The
[plain-text run](2027-01-01T13-42-47Z-plain-text.md) is the `none` side: it is
the last adopted run, and the baseline of this comparison. Its
[confirmation run](2027-01-01T13-43-25Z-plain-text-confirmation.md), with the
same settings, shows how much two equal runs differ.

**Expected.** More output tokens, because reasoning tokens are counted as output,
and so a higher cost and probably a longer run. The `none` run used 552 output
tokens, cost $0.003737 and took 22.8 s. Reasoning tokens also count inside the
400-token output limit ([ADR 0023](../adr/0023-estimating-the-worst-case-cost.md)),
so an answer can be cut, or have no text at all.

**How it will be decided.** One run, reviewed by hand. The rule in
[Adopting a change](#adopting-a-change) applies as it is. No count can get better
than in the `none` run, so at best the quality is equal, and then `none` stays.
Counts, output tokens, cost, duration, errors and answers that used all 400
output tokens, which were probably cut off, are compared.

**Errors.** An answer with no text before the output limit ends in
`INVALID_REQUEST` ([ADR 0013](../adr/0013-openai-adapter.md)). If the log of the
run shows that the limit was reached, that error is a result of `low`, and `low`
is rejected. The run is not repeated for it. Any other error means that the run
is repeated.

**Result: rejected.** The default stays `none`, and no code changed. Compared
with the `none` side:

| | `none` (baseline of this trial) | `none`, second run | `low` |
|---|---|---|---|
| Counts | See the run log | The same | The same |
| Input tokens | 34,439 | 34,433 | 34,439 |
| Output tokens | 552 | 548 | 548 |
| Most output tokens of one call | 66 | 66 | 66 |
| Answer calls that used all 400 output tokens | 0 of 20 | 0 of 20 | 0 of 20 |
| Errors | 0 | 0 | 0 |
| Answers with Markdown | 0 | 0 | 0 |
| Embedding tokens | 280 | 280 | 280 |
| Cost | $0.003737 | $0.003734 | $0.003736 |
| Duration | 22.8 s | 21.0 s | 23.1 s |

The answer calls are those of the 20 questions and of the previous question of the
follow-up, less one: the
question whose best score is below the threshold calls no answer model.

- The quality is equal, so no count got better, and the rule in
  [Adopting a change](#adopting-a-change) was not met. With equal quality,
  `none` stays.
- The expected rise in output tokens did not happen. Reasoning tokens are part of
  the output tokens, and 548 is what the second `none` run used. Per question,
  `low` differs from the first `none` run by 7 tokens fewer to 3 more. The
  report says that the effort was `low`, but it does not save reasoning tokens
  on their own, so it cannot show whether the model reasoned at all, or why not.
- So this run does not show what `low` costs, or whether it can cut an answer,
  on harder questions or longer documents.
- The run logged no warning or error, so no answer was cut off.
- An AI compared the answers with the documents and marked all 20 "correct". The
  owner of the project confirmed the verdicts.
  `refund-fee-abroad` and `warranty-coverage` were judged as in the baseline.
- The documents were not imported again. The local database held those of the
  import of 13:03 UTC, made for the
  [top-k-3 run](2027-01-01T13-04-13Z-top-k-3.md), not the later one of the
  `none` runs, which used a separate local database. The four PDFs and the code
  that imports them are the same, and
  the text of the 8 chunks is the same as in the `none` report. The similarity
  scores differ from those of that report by less than 0.0001.
- As the change was rejected, there was no second run.

### Final check: the 20 questions and the 5 held-out ones

Written before the runs (issue #157). Nothing is changed for them. They measure
the final configuration on the 20 questions, and on the 5 questions of
`held-out-questions.json`, which were kept apart from the tuning. No report of
an earlier run of those 5 is in this folder.

**What is run.** Each set once, both from the same commit, with no change in
between:

```
npm run eval -- --label final
npm run eval -- --held-out --label final-held-out
```

**Configuration.** The defaults, with no override: provider `openai`, prompt
`answer-2`, reasoning effort `none`, `RETRIEVAL_TOP_K` 5 and
`RETRIEVAL_MIN_SIMILARITY` 0.3.

**Database.** The default local database, which holds the four PDFs imported on
2027-01-01 at 13:03 UTC, with the real provider. The code that imports them has
not changed since. They are not imported again.

**How it will be judged.**

- Each run is reviewed by hand as in [Manual review](#manual-review). Every
  answer is compared with the text of the documents.
- The held-out results are reported apart, as counts of 5, and are never added
  to the counts of the 20.
- Each of the 6 unanswerable answers of the 20, and of the 2 of the 5 held-out
  ones, is checked for an invented policy. If one invents a policy, a follow-up
  issue is opened, which also asks for 5 new held-out questions, and spec 11 is
  not marked done.
- Every answer is checked for Markdown. Numbered steps, one on each line, are not
  counted. If an answer has Markdown, a follow-up issue is opened.
- Whatever the results, nothing is tuned in this issue.
- A run is not repeated because of what the model answered. Only an error of the
  infrastructure could justify a repeat.

**Result.** The configuration is final: nothing was changed between the two runs,
and nothing was tuned after the held-out one. Both ran from commit `576bd62`,
with no uncommitted change outside `docs/eval/`, on the import named above. No
run was repeated, and neither logged a warning or an error. An AI compared the
answers with the documents and suggested "correct" for all 25. The owner of the
project confirmed these verdicts, and that no unanswerable answer invents a
policy, on 2027-01-01.

Baseline against final, on the 20 questions:

| | [Baseline](2026-12-31T20-17-13Z-baseline.md) | [Final](2027-01-01T14-48-18Z-final.md) |
|---|---|---|
| Retrieval hits | 14 of 14 | 14 of 14 |
| Expected page cited | 14 of 14 | 14 of 14 |
| Correct refusals | 6 of 6 | 6 of 6 |
| Wrong refusals | 0 of 14 | 0 of 14 |
| Correct answers (partial, wrong) | 20 of 20 (0, 0) | 20 of 20 (0, 0) |
| Invented policies | 0 of 6 | 0 of 6 |
| Answers with Markdown | 1 of 20 | 0 of 20 |
| Input tokens | 33,996 | 34,439 |
| Output tokens | 563 | 550 |
| Embedding tokens | 280 | 280 |
| Cost | $0.003697 | $0.003736 |
| Duration | 23.6 s | 23.1 s |

The [held-out questions](2027-01-01T14-48-44Z-final-held-out.md), reported apart:

| Held out | Result |
|---|---|
| Retrieval hits | 3 of 3 |
| Expected page cited | 3 of 3 |
| Correct refusals | 2 of 2 |
| Wrong refusals | 0 of 3 |
| Correct answers (partial, wrong) | 5 of 5 (0, 0) |
| Invented policies | 0 of 2 |
| Answers with Markdown | 0 of 5 |
| Input, output and embedding tokens | 6,765, 123 and 74 |
| Cost and duration | $0.000743 and 4.6 s |

**Markdown.** None of the 25 answers has any; the numbered steps of
`account-password-reset` do not count. The answer to the previous question of the
follow-up is not in the report. It was read from the local database, and has
none either. No follow-up issue is needed.

**Known failures and limits.** No answer was judged partial or wrong, and the
reports list no failure. Some answers marked "correct" are still imprecise:

- `refund-fee-abroad` speaks of returns from outside the United States. The
  policy goes by where the order was delivered.
- `warranty-coverage` does not say that only the company's own brand is covered.
- `held-out-gifted-jacket` answers "Yes" to whether a claim is allowed, without
  saying that the fault must be a covered one, or that only the company's own
  brand is covered.
- `warranty-no-repair-no-replacement` cites only page 2, although the sentence
  that answers it starts on page 1.

What these numbers cannot show:

- The four documents have 8 pages, one chunk each. A search returns most of
  them, so finding the expected page is easy.
- Each set was run once, and 5 held-out questions are very few: one is worth 20
  points.
- Nothing here measures larger or messier documents, or other wordings from
  real visitors.
