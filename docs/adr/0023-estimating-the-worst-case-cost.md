# 0023. Estimating the worst-case cost of a call

Status: Accepted

## Context

Before a call, spec 09 reserves its worst-case cost. A reservation that is too low lets the month pass the cap. One that is too high is also harmful, because failed and stopped answers keep it (ADR 0002): a few visitors who press stop could then use up the month.

What is known differs. For an import, the text is known. For an answer, the reservation comes before the search, so the excerpts and the earlier exchanges are not known. The app has the tokenizer of the embedding model only (ADR 0014), not the one of the answer model.

## Decision

The feature that makes the call computes its estimate, in tokens. `usage` turns tokens into cost.

**The visitor's text and our own** are counted by their length in UTF-8 bytes. A token of a byte-based tokenizer covers at least one byte, so this is an upper bound whatever the model.

**An answer** (`chat`):

| Part | Tokens reserved |
|---|---|
| Embedding | Bytes of the question. A follow-up adds 1,501: the longest previous question and the line break |
| Instructions, question and its tags | Bytes of the prompt built without excerpts and history, so with `<` already replaced |
| Message framing | 200 |
| Each of `RETRIEVAL_TOP_K` + 1 excerpts | 1,000: twice the 500-token limit of a chunk, with its tag and document name |
| History, for a follow-up only | 3 x (1,500 for the question + 800 for the answer, twice its limit) |
| Output | 400, the limit that is sent. It includes reasoning tokens |

With the default models and settings this is about $0.0010 for a first question and $0.0016 for a follow-up.

**An import** (`knowledge`): twice the token count of the chunks. The count itself is that of the embedding model. The factor covers batches that are repeated after an error and the rougher count of the fake provider, and costs almost nothing.

**Retries.** The adapter repeats an embedding batch only after an error response, which we take as not billed, and never repeats an answer (ADR 0013).

**What is not guaranteed.** The factor of 2 for excerpts and earlier answers is a margin, not a proof. A document made mostly of `<`, which the prompt replaces by a longer character, or with a very long name in a non-Latin script, can pass it. When the call succeeds, its real cost is recorded in full with a warning (ADR 0022). Only the admin can upload documents.

## Alternatives considered

- **Bytes for everything.** Closer to a proof, but two to three times higher for ordinary excerpts, and chunks have no limit in bytes.
- **Reserve again after the search, when the prompt is known.** Tighter, but the second refusal would come after the stream has started and after a paid call.
- **Leave out excerpts that do not fit the reservation.** A hard limit, but it can make an answer worse in order to save a fraction of a cent.
- **Read the history before reserving.** A tighter estimate for follow-ups, but changes the finished flow of ADR 0020 for less than a tenth of a cent.
- **Add the tokenizer of the answer model.** It must match a model that can be changed by configuration.

## Consequences

- About 3,000 stopped or failed first answers use up a budget of $3.
- Changing the prompt, the history limit, the chunk size, the question length or the output limit changes the estimate. It must be built from the same constants, never from copies.
- The warning about a real cost above the estimate is the sign that a factor is too low.
- A higher `RETRIEVAL_TOP_K` reserves more per question.
