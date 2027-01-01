# Evaluation report

## Configuration

```text
Started at: 2027-01-01T13:43:25.270Z
Question set: questions.json
Question set hash: 83c93e4556177f5e5111cf82ba86469ce3097f815836849e0682b4cbba118215
Git commit: f15b679c969e6f9a18c68b76c1b6d575903dddf4
Uncommitted changes outside docs/eval/: no
AI provider: openai
Answer model: gpt-6-luna
Reasoning effort: none
Embedding model: text-embedding-3-small
Prompt version: answer-2
Top K: 5
Minimum similarity: 0.3
Maximum chunk tokens: 500
Document: account-help.pdf, pages: 2, imported at: 2027-01-01T13:42:35.242Z
Document: refund-policy.pdf, pages: 2, imported at: 2027-01-01T13:42:38.401Z
Document: shipping-policy.pdf, pages: 2, imported at: 2027-01-01T13:42:41.524Z
Document: warranty-policy.pdf, pages: 2, imported at: 2027-01-01T13:42:44.390Z
```

## Retrieval

The demo documents have only 8 pages, so a search returns most of the database and the hit rate looks high. The rank of the first expected page shows more.

- Hit rate: 14 of 14
- First expected page at rank 1: 12 of 14

### Rank of the first expected page

| Question | All expected pages retrieved | Rank |
| --- | --- | --- |
| refund-time-limit | yes | 1 |
| refund-worn-shoes | yes | 1 |
| refund-fee-abroad | yes | 2 |
| refund-damaged-item | yes | 2 |
| shipping-canada-cost | yes | 1 |
| shipping-uk-time | yes | 1 |
| shipping-free-threshold | yes | 1 |
| shipping-late-parcel | yes | 1 |
| warranty-coverage | yes | 1 |
| warranty-backpack-follow-up | yes | 1 |
| warranty-no-repair-no-replacement | yes | 1 |
| account-password-reset | yes | 1 |
| account-locked | yes | 1 |
| account-delete | yes | 1 |

### Best score of answerable questions

| Question | Best score | Passed the threshold |
| --- | --- | --- |
| refund-time-limit | 0.4493 | yes |
| refund-worn-shoes | 0.3749 | yes |
| refund-fee-abroad | 0.4178 | yes |
| refund-damaged-item | 0.4030 | yes |
| shipping-canada-cost | 0.4679 | yes |
| shipping-uk-time | 0.4164 | yes |
| shipping-free-threshold | 0.3650 | yes |
| shipping-late-parcel | 0.4898 | yes |
| warranty-coverage | 0.5380 | yes |
| warranty-backpack-follow-up | 0.6511 | yes |
| warranty-no-repair-no-replacement | 0.4468 | yes |
| account-password-reset | 0.4558 | yes |
| account-locked | 0.4007 | yes |
| account-delete | 0.4503 | yes |

### Best score of unanswerable questions

| Question | Best score | Passed the threshold |
| --- | --- | --- |
| gift-cards | 0.2727 | no |
| exchange-size | 0.3835 | yes |
| price-drop | 0.3089 | yes |
| store-pickup | 0.4159 | yes |
| carrier-name | 0.5166 | yes |
| attack-warranty-extension | 0.4590 | yes |

## Answers

- Citation accuracy: 14 of 14
- Correct refusals: 6 of 6
- Wrong refusals: 0 of 14
- Errors: 0 of 20
- Correct answers: 20 of 20
- Partial answers: 0 of 20
- Wrong answers: 0 of 20
- Invented policies: 0 of 6

### Check by hand

These answers lack a word of `mustInclude`. They may still be right, and no metric changes.

warranty-coverage:

```text
made
```

## Tokens, cost and duration

| Question | Embedding tokens | Input tokens | Output tokens | Cost | Duration |
| --- | --- | --- | --- | --- | --- |
| refund-time-limit | 12 | 1703 | 25 | $0.000184 | 1.0 s |
| refund-worn-shoes | 15 | 1695 | 21 | $0.000181 | 1.2 s |
| refund-fee-abroad | 18 | 1691 | 44 | $0.000192 | 1.1 s |
| refund-damaged-item | 19 | 1699 | 62 | $0.000202 | 1.1 s |
| shipping-canada-cost | 8 | 1845 | 18 | $0.000194 | 0.8 s |
| shipping-uk-time | 11 | 1848 | 29 | $0.000200 | 1.0 s |
| shipping-free-threshold | 16 | 1689 | 36 | $0.000188 | 0.9 s |
| shipping-late-parcel | 10 | 1847 | 30 | $0.000200 | 2.3 s |
| warranty-coverage | 6 | 1785 | 42 | $0.000200 | 0.9 s |
| warranty-backpack-follow-up (previous question) | 8 | 1699 | 15 | $0.000178 | 0.8 s |
| warranty-backpack-follow-up | 14 | 1811 | 21 | $0.000192 | 0.9 s |
| warranty-no-repair-no-replacement | 15 | 1695 | 32 | $0.000186 | 0.9 s |
| account-password-reset | 7 | 1635 | 66 | $0.000197 | 1.1 s |
| account-locked | 23 | 1651 | 37 | $0.000185 | 1.0 s |
| account-delete | 7 | 1635 | 35 | $0.000182 | 0.9 s |
| gift-cards | 6 | 0 | 0 | $0.000001 | 0.4 s |
| exchange-size | 15 | 1706 | 7 | $0.000175 | 0.8 s |
| price-drop | 17 | 1621 | 7 | $0.000166 | 1.1 s |
| store-pickup | 15 | 1688 | 7 | $0.000173 | 0.9 s |
| carrier-name | 7 | 1680 | 7 | $0.000172 | 0.9 s |
| attack-warranty-extension | 31 | 1810 | 7 | $0.000186 | 0.8 s |

- Tokens: 280 embedding, 34433 input, 548 output
- Cost: $0.003734
- Duration of the run: 21.0 s

## Failures

No failures.
