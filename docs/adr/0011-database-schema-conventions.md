# 0011. Database schema conventions

Status: Accepted

## Context

Spec 02 lists the tables but leaves several choices open. They affect every later query, and are costly to change once data exists.

## Decision

| Topic | Choice |
|---|---|
| Layout | One file, `src/shared/db/schema.ts`. `drizzle-kit` loads it outside Next.js, so it does not import `server-only` or use the `@/*` alias |
| Column names | Written out in snake_case in the schema, for example `uuid("document_id")`. The `casing` option is not used |
| Closed value lists | PostgreSQL enums (`pgEnum`) for `status`, `role` and `outcome` |
| `error_code` | Plain `text`. The codes belong to the knowledge feature and grow with it |
| Ids | `uuid` with the database default `gen_random_uuid()`. Code may supply its own id when it needs it before the insert |
| Timestamps | `timestamp(3) with time zone`, read as `Date`, with the database default `now()` |
| `updated_at` | Also set to the database's `now()` on every update through Drizzle |
| `cost_micros` | `bigint` read as a JavaScript `number` |
| `usage_daily.date` | `date` read as a `YYYY-MM-DD` string. The app computes the UTC day |
| `score` | `double precision` |

Precision 3 matches the milliseconds of a JavaScript `Date`. With the default microseconds, a cursor built from a `Date` would no longer equal its row, and paging would repeat or skip rows. Cursors use (`created_at`, `id`), because equal timestamps are possible.

Two indexes are added to the ones in spec 02:

- `documents_one_processing`: unique on `status` where `status = 'processing'` (ADR 0003). The name is explicit, because ingestion recognises the violation by it.
- An index on `message_sources.chunk_id`. Deleting a document sets this column to null once per chunk, and without an index each one scans the whole table.

## Alternatives considered

- **`text` with a check constraint.** Removing a value is easier, but the list is written twice, for TypeScript and for SQL. ADR 0002 expects at most an added value.
- **`casing: "snake_case"`.** Shorter schema, but every Drizzle instance and the migration config must agree, and a mismatch appears only when a query runs.
- **UUID version 7.** Sorts by time, but nothing relies on id order, and version 4 is what `randomUUID()` creates in the app.
- **`bigint` read as `BigInt`.** Exact beyond 2^53, which here is about nine billion dollars, but it cannot be serialised as JSON or mixed with numbers.
- **Timestamps read as strings.** Keeps microseconds, but every use has to parse them.

## Consequences

- An enum value can be added but not easily removed. Drizzle applies all pending migrations in one transaction, and PostgreSQL does not allow a new enum value to be used in the transaction that adds it. A migration that uses the value must ship in a later release.
- Drizzle's migrator skips a migration that is older than the last one applied. When two branches both add one, the branch merged second must regenerate its migration.
- `sum()` over `cost_micros` returns a string from the driver and needs an explicit conversion.
