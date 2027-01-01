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
