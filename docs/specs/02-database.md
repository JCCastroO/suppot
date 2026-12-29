# Stage 02: Database and migrations

## Goal

A PostgreSQL schema with vector support, created only through versioned migrations.

**Depends on:** 01

## Scope

**In:** Docker Compose, Drizzle, schema, migrations, client, test database, health endpoint.

**Out:** feature queries, Neon.

## Requirements

1. Local PostgreSQL must run with `pgvector/pgvector:pg18`, a named volume and a health check.
2. The first migration must enable `vector`; the second creates the tables.
3. Migrations must run through `DATABASE_URL_DIRECT`; the app uses `DATABASE_URL`.
4. The client must reuse one pool across hot reloads.
5. Applied migrations must never be edited.
6. Integration tests must use a real pgvector database.
7. `GET /api/health` returns 200 without touching the database. `GET /api/health/ready` checks the database and returns 200 or 503.

## Install

```bash
npm i drizzle-orm pg
npm i -D drizzle-kit @types/pg @testcontainers/postgresql tsx
```

## Data model

All ids are UUIDs. All timestamps have a time zone.

**documents**: `id`, `name`, `status` (`processing`, `ready`, `failed`), `page_count` nullable, `error_code` nullable, `created_at`, `updated_at`

**chunks**: `id`, `document_id` (FK, cascade delete), `page`, `position`, `content`, `embedding vector(1536)`. Unique on (`document_id`, `position`).

**conversations**: `id`, `visitor_id`, `created_at`. Index on `created_at`.

**messages**: `id`, `conversation_id` (FK, cascade delete), `role` (`user`, `assistant`), `content`, `outcome` nullable (`answered`, `not_found`, `error`), `created_at`. Indexes on `conversation_id` and on (`outcome`, `created_at`).

**message_sources**: `id`, `message_id` (FK, cascade delete), `chunk_id` nullable (FK, set null on delete), `citation_number`, `document_name`, `page`, `excerpt`, `score`. Unique on (`message_id`, `citation_number`).

**usage_daily**: `date`, `subject`, `questions`, `input_tokens`, `output_tokens`, `cost_micros` (bigint). Primary key (`date`, `subject`).

### Why it looks like this

- `message_sources` copies the excerpt so that old conversations stay accurate after a document is deleted.
- Unanswered questions are a filter on `messages.outcome`, not a table.
- `subject` is `visitor:<id>`, `ip:<hash>` or `global`, so one table serves both limits and the cost cap.
- Cost is an integer in millionths of a dollar, which avoids rounding errors.

## Commands

| Script | Runs |
|---|---|
| `db:up` | `docker compose up -d --wait` |
| `db:generate` | `drizzle-kit generate` |
| `db:migrate` | `drizzle-kit migrate` |

Create the first migration with `drizzle-kit generate --custom --name=enable-pgvector`, then add:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

## Acceptance criteria

- [ ] `db:up` then `db:migrate` creates the schema on an empty database.
- [ ] Running `db:migrate` again changes nothing.
- [ ] Data survives a container restart.
- [ ] Deleting a document deletes its chunks and keeps old message sources with a null `chunk_id`.
- [ ] `/api/health/ready` returns 503 when the database is stopped.

## Tests

- Migrations apply to an empty database.
- Cascade and set-null rules.
- A cosine query returns the closest of three known vectors first.

## Suggested PRs

1. Docker Compose, client, health endpoints.
2. Schema and migrations.
3. Integration test helper.

## Watch out for

- The PostgreSQL 18 image stores data differently: mount the volume at `/var/lib/postgresql`, not `/var/lib/postgresql/data`.
- `drizzle-kit` does not load `.env.local` by itself. Load it in `drizzle.config.ts`.
- If you use `casing: "snake_case"`, set it in both the Drizzle config and the client.
