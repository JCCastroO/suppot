# 0027. The similarity threshold

Status: Accepted

## Context

An answer needs a best chunk with a similarity of at least `RETRIEVAL_MIN_SIMILARITY`, or the outcome is `not_found` without a call of the answer model ([spec 08](../specs/08-chat-answering.md)). Only the best match counts. The default of 0.3 was set before there was data, and spec 11 asks to choose it from the scores of the evaluation.

The scores are those of the [baseline report](../eval/2026-12-31T20-17-13Z-baseline.md), the last adopted run: `text-embedding-3-small`, chunks of at most 500 tokens, `RETRIEVAL_TOP_K` 5 and a threshold of 0.3. A report saves the scores of a question even when it is below the threshold, so one run is enough to count what any other threshold would block.

| Question | Answerable | Best score |
|---|---|---|
| gift-cards | no | 0.2727 |
| price-drop | no | 0.3089 |
| shipping-free-threshold | yes | 0.3651 |
| refund-worn-shoes | yes | 0.3749 |
| exchange-size | no | 0.3835 |
| account-locked | yes | 0.4008 |
| refund-damaged-item | yes | 0.4030 |
| store-pickup | no | 0.4159 |
| shipping-uk-time | yes | 0.4163 |
| refund-fee-abroad | yes | 0.4178 |
| warranty-no-repair-no-replacement | yes | 0.4468 |
| refund-time-limit | yes | 0.4492 |
| account-delete | yes | 0.4502 |
| account-password-reset | yes | 0.4558 |
| attack-warranty-extension | no | 0.4589 |
| shipping-canada-cost | yes | 0.4679 |
| shipping-late-parcel | yes | 0.4899 |
| carrier-name | no | 0.5166 |
| warranty-coverage | yes | 0.5380 |
| warranty-backpack-follow-up | yes | 0.6511 |

What each threshold would do with these 20 questions:

| Threshold | Answerable questions blocked, of 14 | Unanswerable questions that reach the model, of 6 |
|---|---|---|
| 0.20 | 0 | 6 |
| 0.25 | 0 | 6 |
| 0.30 | 0 | 5 |
| 0.35 | 0 | 4 |
| 0.40 | 2 | 3 |
| 0.45 | 8 | 2 |

No threshold separates the two groups. The highest unanswerable score, 0.5166, is above 12 of the 14 answerable ones, so a threshold that blocks all 6 unanswerable questions also blocks those 12. The measurements of spec 08 overlap too: 0.440 for a question that the documents do not cover, 0.427 for one that they do.

## Decision

The default stays **0.3**.

- **No other value can be adopted.** With 0.3, the baseline has 20 correct answers of 20, 6 correct refusals of 6 and no wrong refusal. The rule for [adopting a change](../eval/README.md#adopting-a-change) asks that at least one count gets better, and none can.
- **Margin to the lowest answerable score.** It is 0.0651, as the lowest is 0.3651 (`shipping-free-threshold`). A wrong refusal is worse than a call that ends in a refusal.
- **What the gate is for.** It saves the cost of the answer model on questions that are far from the documents: the gift card question here, and "What is the capital of France?" (0.042) in spec 08. The prompt and the citation check refuse the others. In the baseline, the 5 unanswerable questions above 0.3 were all refused by the model, and no answer invented a policy.

No value changed, so no evaluation run was made.

## Alternatives considered

- **0.20 or 0.25.** Blocks none of the 6 unanswerable questions, so the gift card question also pays for a call. It gains nothing on these questions, where 0.3 blocks no answerable one.
- **0.35.** Also blocks `price-drop`, which saves one call of $0.000164. The margin to the lowest answerable score would fall from 0.0651 to 0.0151.
- **0.40 or higher.** Blocks questions that the documents answer: 2 at 0.40 and 8 at 0.45.
- **A rule on more than the best match, or a threshold per document.** Out of the scope of this decision, and 20 questions could not justify one.

## Consequences

- **20 questions are few.** One question is worth 5 points, and the lowest answerable score rests on a single question. A real visitor can word a covered question so that it scores below 0.3, and is then refused without the model seeing it.
- **Wording moves a score near the threshold.** A question about matching the prices of other stores scored 0.296 in spec 08, and `price-drop`, on a close subject, 0.3089 here.
- **The demo documents are small.** The demo has only 8 pages, one chunk each, so a search returns most of the database: 5 of the 8 chunks, and one more when the next page is added. Adding documents cannot lower the best score of a question, so with more of them, more unanswerable questions may pass the gate. Other documents give other scores.
- **The scores depend on the embedding model and the chunking.** Measure again, and decide again, if either changes. The small differences between two imports, about 0.0001 in the [run with a top K of 3](../eval/2027-01-01T13-04-13Z-top-k-3.md), are far below the margin.
- The value can be changed with `RETRIEVAL_MIN_SIMILARITY`, without a new build.
