# 0022. Reserving usage in one transaction

Status: Accepted

## Context

Spec 09 checks three things before a question may use OpenAI: the daily limit of the visitor, the daily limit of the IP, and the cost cap of the month. Simultaneous requests must not pass any of them, and a refused request must change nothing.

`usage_daily` has one `global` row per day, but the cap is per month. Locking today's row is not enough: around midnight, two requests can lock the rows of two different days and both see room for the last cent. The app reaches the database through a transaction pooler (ADR 0012), and the web app, the command line and an overlapping revision are separate processes.

## Decision

**One lock.** Every reservation runs in one short transaction that first takes one fixed advisory lock, `pg_advisory_xact_lock`. The lock covers all days, months and subjects, and ends with the transaction. ADR 0003 rejected a *session* advisory lock; one that belongs to a transaction works through the pooler, which keeps a transaction on one connection.

| Step | Statement |
|---|---|
| 1 | Begin, with isolation `read committed` set explicitly |
| 2 | `set local lock_timeout = '5s'` |
| 3 | Take the advisory lock, alone in its statement |
| 4 | Read the sum of `cost_micros` of the `global` rows of the UTC month, and today's `questions` of the visitor and the IP |
| 5 | Decide, in a function without database access |
| 6 | If allowed, one upsert that adds to the rows of today |

Step 3 must not share a statement with step 4. In `read committed` each statement sees what was committed when it started, so a sum in the statement that waits for the lock would be out of date. Every query inside uses the transaction, never a second connection, and nothing else happens inside, such as a call to another service.

**Rules.**

- The cap is checked first: `month total + estimate > cap` gives `DEMO_PAUSED`. Exactly the cap is allowed. Then a daily limit that is already reached gives `VISITOR_LIMIT`.
- The day is computed once, from the clock of the app, when the reservation starts.
- `questions` is counted on the visitor and IP rows. Cost and tokens are kept on the `global` row only. `input_tokens` holds embedding and answer input together; `cost_micros` is the value that counts.
- An error, including the lock timeout, is thrown. The caller has no reservation and refuses the request.

**Settlement.** A reservation is a plain value: its day and its reserved cost. `settleUsage` runs one `UPDATE` that adds the difference between real and reserved cost to the `global` row of that day. It does not take the advisory lock. It locks a single row, so it cannot deadlock with a reservation, and a reservation that does not see it yet sees the reserved cost.

- A real cost above the reserved one is recorded in full, with a warning in the log. The total can then pass the cap by that difference, and the next reservation is refused.
- `settleUsage` never rejects. It logs a failure, and the reserved cost stays.
- A caller settles a reservation once. Nothing in the database prevents a second time.

**IP address.** The limit counts an IPv4 address, or the /64 network of an IPv6 address, because one customer usually controls a whole /64. An IPv4 address written as IPv6 (`::ffff:192.0.2.1`) counts as IPv4. The result is stored as an HMAC-SHA256 with the `ip-hash` key (ADR 0004). The sign-in limit of ADR 0016 keeps the full address.

No schema change is needed.

## Alternatives considered

- **Lock today's `global` row.** No advisory lock, but wrong around midnight, as described above.
- **Lock the `global` row of the first day of the month.** Correct, but needs a row that exists only to be locked, and a fixed lock order for the other rows.
- **A row with the total of the month.** One conditional `UPDATE` could check the cap, but it needs a migration, stores the same sum twice, and the three subjects still need a lock order.
- **`serializable` isolation.** No explicit lock, but simultaneous requests fail and must be retried, and a retry limit would refuse questions that fit.
- **A counter in memory.** Misses the other processes and is lost at a restart.
- **A table of reservations.** Shows open reservations and makes a second settlement harmless, but adds a table, a cleanup and a migration for a rare mistake.

## Consequences

- Reservations wait for each other. Each takes a few short queries, which is far more than this demo needs.
- If the lock is held for more than 5 seconds, questions and imports are refused with a server error.
- A reservation that is never settled counts until the end of its month.
- A person with several /64 networks, or several IPv4 addresses, still gets several limits. The monthly cap is the final limit.
- Rows of visitors and IPs are not deleted. They hold no plain address.
- Every future writer that checks a limit must take the same lock.
