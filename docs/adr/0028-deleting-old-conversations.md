# 0028. Deleting old conversations

Status: Accepted

## Context

Questions of customers are kept with no time limit, and the chat page does not say that they are stored. The owner decided on 2027-01-01:

- Conversations are kept for **90 days**.
- The chat page was to say, in these words: "Your questions are stored for 90 days and can be read by our team. Please don't share personal information."

The owner changed the words on **2027-01-02**, because they did not say that questions go to another company. The chat page now says:

> Your questions are sent to OpenAI to generate answers, stored for 90 days and can be read by our team. Please don't share personal information.

The sentence of 2027-01-01 above is no longer shown. The period of 90 days did not change.

What the code and the specs already fix:

- `conversations` has only `created_at`, with an index. Nothing records the last message.
- Messages, replies and source copies are removed with their conversation by `on delete cascade`. Each of these foreign keys has an index that serves it.
- `usage_daily` has no foreign key to or from a conversation.
- A conversation continues only while the page stays open and the visitor cookie is valid. The cookie lasts 30 days and is not renewed. Only the browser enforces that: the signed value holds no date.
- In production the app scales from 0 to 1 replica ([spec 14](../specs/14-terraform-infrastructure.md)), and two revisions can overlap during a deployment. With no visitors, no app process runs.
- The production image holds the standalone build, without `tsx` or `scripts/` ([spec 13](../specs/13-production-container.md)). None of specs 13 to 15 is built yet.

## Decision

### What is deleted

A conversation is deleted, whole, when its `created_at` is more than 90 days of 24 hours ago. Its `created_at` is the time of its first question.

- **No question outlives the notice**, apart from the delay of the daily run below. This also holds for a client that keeps an expired cookie.
- A later question is kept for less than 90 days. With a normal browser it is kept for at least about 60, because the cookie ends after 30.

### How rows are removed

One statement, `delete from conversations where created_at < cutoff`. The cascades do the rest, and **no migration or index is needed**.

| Case | Result |
|---|---|
| Run twice | The second run finds nothing |
| Two runs at once | One waits for the other, then skips the rows that are gone |
| Stopped halfway | The statement is rolled back, and the next run does all of it |
| A question or reply is being saved | Its foreign key check and the delete wait for each other. Saved first, it is deleted with the conversation. Saved second, the insert is refused |
| The refused question or reply | The visitor sees the general error, and the next question gets "conversation expired". The reserved or settled cost stays |
| A document is deleted at the same time | Both change `message_sources`, so a deadlock is possible but unlikely. PostgreSQL stops one of them, and it can be run again |

No batches: a run removes about one day of conversations, and the daily limits and the cost cap keep that small. Add them if a run ever takes more than a minute.

### Usage and the cost cap

The deletion never touches `usage_daily`. The cap is a sum over that table only (ADR 0022), so it cannot change. A test compares the rows before and after.

### Where the code lives

The `chat` slice owns it, with no new edge in ADR 0001.

| Part | Place |
|---|---|
| `conversationRetentionDays = 90` | `src/features/chat/conversation-retention.ts`, safe for the browser like `question-limits.ts` |
| The notice, built from that constant | `ui/chat-texts.ts`. A test compares it with the exact approved sentence |
| The delete statement | `server/conversations.ts` |
| `deleteOldConversations()`, the public API | `server/`, exported by `index.ts`. It computes the cutoff, deletes, logs and returns the count. A variant that takes the clock stays internal, for tests |
| The command | `scripts/delete-old-conversations.ts`, as `npm run conversations:delete-old` |

The period is a constant and not an environment variable. A variable could make the deletion differ from what the page promises.

**Log.** One line per successful run, also when the count is 0: `Old conversations deleted`, with `deletedConversations`. No ids, no text. A failure prints only the name and code of the error, as the other scripts do, and exits with a non-zero code.

**Loading the chat feature.** ADR 0026 says to give the feature a second public entry when a second script needs it. This is that script, but it reuses the one-line `react-component.ts` import instead, moved to `scripts/` so that both share it. The second entry would change the lint rules, their tests and the page. This replaces that sentence of ADR 0026. A test runs the real command, so a React update that breaks it fails in CI.

### How it runs in production

A **scheduled Azure Container Apps job** runs the command once a day, at 03:00 UTC, in the environment of the app.

| Topic | Choice |
|---|---|
| Image | The one of the app, with another start command |
| Command | The script, bundled into one JavaScript file when the image is built, with `esbuild` as a pinned development dependency |
| Secrets | `DATABASE_URL` only, read with the identity of the app |
| Limits | One replica, one retry, stopped after 5 minutes |
| Version | The deploy workflow updates the image of the job after the checks of the new app version pass |

The job does not depend on visitors, replicas or revisions. It wakes Neon once a day for a few minutes.

**How late.** A conversation is deleted at most about one day after its 90 days. Each failed day adds one day.

**How a failure is noticed.** An alert sends an email when the log has had no `Old conversations deleted` line for two days. It looks for the missing success, so it also covers a job that never started.

**Before real customers use the chat**, the job must have run once in production and the alert must exist. Until then, the notice promises something that nothing does.

### The notice

Since 2027-01-02 it reads: "Your questions are sent to OpenAI to generate answers, stored for 90 days and can be read by our team. Please don't share personal information." The number comes from `conversationRetentionDays`.

It is in the empty state of the chat, before the suggested questions in reading order. A suggested question also sends a question, so a notice only near the input could come too late for a screen reader. It is plain visible text, with no dialog and no button.

### The demo header

The owner decided on 2027-01-02: the header "This is a demo with fictional data. Please do not share personal information." **stays while the app serves the fictional Northwind documents**, including after the first deployment. **Remove it when real company documents are loaded.**

## OpenAI's terms on API data

Checked on **2027-01-02**, on OpenAI's pages. The notice is consistent with what they say.

**What the app sends** (`src/shared/ai/openai-provider.ts`):

- `/v1/embeddings`: the text of a question, and the text of the documents when they are imported. No storage option is set.
- `/v1/responses`: the instructions, the excerpts, the question and earlier exchanges of the conversation, with `store: false`.
- Neither request sets a caching option, or a `user` or `safety_identifier` value.

**What the terms say:**

| Topic | Result |
|---|---|
| Training | API data is not used to train or improve OpenAI's models unless we opt in to share it |
| Abuse monitoring | Logs can hold prompts, responses and derived metadata. Both endpoints keep them for up to 30 days, unless longer retention is required by law, or is reasonably necessary to protect OpenAI's services or a third party from harm |
| Application state of embeddings | None |
| Application state of responses | 30 days by default or with `store=true`. The app sets `store: false`. This does not mean that OpenAI keeps nothing: abuse monitoring still applies |
| Prompt caching | May keep encrypted key/value tensors as application state, not retained after a 24-hour expiration |
| Who has access | Authorized employees, and specialized third-party contractors under confidentiality who review for abuse and misuse |
| Our duty | To give all notices, and hold all rights, consents and authorizations, that data protection law requires. To obtain from end users any consents needed for OpenAI to deliver the services. Whether the notice is enough for this is a legal question that this ADR does not answer |

**Sources**, with the date each page shows:

- [Data controls guide](https://developers.openai.com/api/docs/guides/your-data) (no date shown): training, abuse monitoring, application state and prompt caching.
- [Enterprise privacy](https://openai.com/enterprise-privacy/) (updated January 8, 2026): up to 30 days to provide the services and identify abuse, then removed unless legally required to retain them, and who has access.
- [How your data is used](https://openai.com/policies/how-your-data-is-used-to-improve-model-performance/) (updated March 13, 2026): no training on API inputs and outputs by default.
- [Services Agreement](https://openai.com/policies/services-agreement/) (effective January 1, 2026), section 4.2: no use of Customer Content to develop or improve the services unless the customer agrees. Section 3.2: the consents of end users. The end of the agreement, after these sections, was not read in full.
- [Data Processing Addendum](https://openai.com/policies/data-processing-addendum/) (effective January 1, 2026), section 3.1: the notices, rights, consents and authorizations.

**To confirm before launch:** that data sharing is off in the settings of our OpenAI organization. Only the owner can see them, so this was not checked.

## Alternatives considered

**What the 90 days count from**

- **The last message.** Keeps a whole conversation together for longer, but the first question could be stored for about 120 days, or without limit by a client that keeps its cookie. The notice would be false. It also needs a join or a new column.
- **Each message on its own.** Every question gets exactly 90 days, but conversations lose their first questions, and the list shows a wrong first question and date.

**How it runs**

- **A timer in the app.** No new infrastructure, but nothing runs at 0 replicas, so with no visitors there is no limit to the delay.
- **Delete when a request arrives.** The same problem, and a visitor waits for it.
- **A scheduled GitHub Actions workflow.** The closest second. It needs no bundle and can copy the sign-in of the migration job. But GitHub can delay or drop scheduled runs, and disables them in a public repository after 60 days without activity. A finished project would stop keeping its promise. It would also give a daily job the direct database URL.
- **`pg_cron` in Neon.** Runs only while the database is awake, and puts the period in a second place.
- **A protected endpoint called by a scheduler.** No bundle, but a public address that deletes data, one more secret, and still a scheduler.
- **A second image with the sources and `tsx`.** No bundler, but two images to build, publish and keep equal.
- **By hand.** Nobody remembers a daily task.

**Other**

- **Hide old conversations and delete them later.** The text is still stored, so the notice would be false.
- **Remove only the text and keep the rows.** Keeps statistics that nobody asked for, and every reader must handle empty messages.

## Consequences

- Admins lose conversations and unanswered questions after 90 days. What is missing from the documents must be acted on before that.
- A deletion cannot be undone.
- **Shortening the period** deletes more at the next run. **Lengthening it** would break the promise made to earlier visitors, so it needs a new decision. Either way the text changes and needs approval.
- The command can also be run by hand. It deletes from whatever database `DATABASE_URL` names, always with the 90-day limit.
- `esbuild` is added with spec 13, not before. If the bundle does not work in the image, the second image above is the fallback.

**What can still hold the text of a question after the deletion:**

| Place | How long |
|---|---|
| Neon history | 6 hours, as spec 14 sets it. A restore brings deleted rows back, and the next run deletes them again |
| Neon branches, snapshots and manual dumps | Until someone deletes them. Do not keep any with customer data |
| OpenAI | Questions are sent there to be answered. Abuse monitoring logs can hold them for up to 30 days, or longer in the cases above, also with `store: false`. We cannot delete them. See "OpenAI's terms on API data" |
| Evaluation files in `docs/eval/` and `scripts/evaluation/` | Forever, in Git. They hold our own test questions. Never add the question of a customer |
| Copies made by admins, such as a screenshot | Outside our control |

Logs never hold questions. They hold conversation and reply ids for 30 days. The visitor rows of `usage_daily` are not deleted (ADR 0022): they hold the random visitor id, a day and a count, and no text.

## Work for later specs

- **Spec 13:** bundle the command into the image, and prove in CI that it runs there.
- **Spec 14:** the job, the alert and its email address. Confirm the price of the alert against the budget, and that its time window can cover two days.
- **Spec 15:** update the image of the job after the checks, and give the runbook the steps to run it by hand and to react to the alert.
