# Stage 09: Usage limits

## Goal

The public demo stays online and can never cost more than planned.

**Depends on:** 02, 08

## Scope

**In:** daily limits, monthly cost cap, bot check, usage records.

**Out:** billing, usage charts, per-customer plans.

## Requirements

1. All limits must be enforced on the server before any OpenAI call.
2. Defaults: 20 questions per visitor per day, 60 per IP per day, $3 per calendar month in total. Days and months use UTC.
3. Counting must be atomic, so that simultaneous requests cannot pass the limit.
4. The IP must be stored only as an HMAC, never in plain text.
5. Before a call, the worst-case cost must be reserved on the `global` row. Afterwards, it is corrected with the real usage.
6. If the real usage is unknown, the reserved cost stays.
7. Evaluation runs and document imports must also count toward the cost cap.
8. If the limit check fails because of an error, the request must be refused, not allowed.
9. The first message of a conversation must pass a Cloudflare Turnstile check, verified on the server.

## Public API of the feature

```ts
reserveQuestion(subjects: UsageSubjects, estimate: CostEstimate): Promise<Result<Reservation, LimitErrorCode>>
settleUsage(reservation: Reservation, usage: ActualUsage): Promise<void>
```

| Code | Status | Message |
|---|---|---|
| `VISITOR_LIMIT` | 429 | You've reached today's question limit. Come back tomorrow. |
| `DEMO_PAUSED` | 503 | The demo has reached its monthly budget. It will be back next month. |
| `BOT_CHECK_FAILED` | 400 | We couldn't verify your request. Reload the page and try again. |

`VISITOR_LIMIT` also covers the IP limit.

These are the messages for a visitor. For a refused import, the admin reads the message of `DEMO_PAUSED` in [stage 07](07-documents-admin.md#messages).

## Cost formula

```text
cost = input_tokens x input_price + output_tokens x output_price + embedding_tokens x embedding_price
```

Prices come from the table in stage 04. Round up to the next millionth of a dollar.

## Acceptance criteria

- [ ] Question 21 on the same day returns 429 without an OpenAI call.
- [ ] 30 simultaneous requests from a new visitor allow exactly 20.
- [ ] When the cap is reached, all questions return `DEMO_PAUSED`.
- [ ] Clearing cookies does not bypass the IP limit.
- [ ] No plain IP address is in the database or the logs.
- [ ] A forged or reused Turnstile token is rejected.

## Tests

- Cost calculation and rounding.
- Real parallel requests against PostgreSQL.
- Reservation kept when the stream fails.
- Day and month change in UTC.

## Suggested PRs

1. Usage repository, cost calculation and concurrency tests.
2. Integration with chat, import and error messages.
3. Turnstile.

## Watch out for

- People in the same office share an IP, so the IP limit must be higher than the visitor limit.
- Turnstile has official test keys. Use them locally and in CI.
- The prepaid OpenAI balance with auto-reload off is the last line of defense, not a replacement for this stage.
