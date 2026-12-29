# 0010. Integration tests: one container, one database per test file

Status: Accepted

## Context

Integration tests need a real pgvector database (spec 02). Tests in specs 05 and 09 use several connections and real commits, so wrapping each test in a transaction that is rolled back does not work. Vitest runs files in parallel. Starting a container takes seconds; unit tests should not pay for it.

Feature tests sit inside their feature (ADR 0006), but lint only lets a feature import `shared` and its allowed features.

## Decision

**Two Vitest projects.** `integration` holds `*.integration.test.ts`; `unit` holds every other test. `npx vitest run` runs both. `npx vitest run --project unit` needs no Docker.

**One container per run.** The global setup of the `integration` project starts `pgvector/pgvector:pg18`, applies the committed migrations to a template database, closes its connections, and provides the server address. Its teardown stops the container. If Docker is unavailable, the setup throws and the run fails.

**One database per file.** A test file calls `createTestDatabase()` in `beforeAll`. It runs `CREATE DATABASE <random name> TEMPLATE <template>` and returns the connection string and a function that drops the database. An option creates an empty database, for the tests of the migrations themselves. Tests in one file share its database and clean up after themselves.

**The helper lives in `tests/support/`.** One lint policy is added: a `*.test.ts` or `*.test.tsx` file inside a feature may import from `tests/`. Production code may not. The import is relative.

## Alternatives considered

- **A container per file.** Full isolation, but each file pays the start time and memory.
- **A schema per file.** The `vector` type and the migrations live in named schemas, and `search_path` would have to be set on every connection.
- **Truncate between files.** Forces the files to run one after another.
- **The helper in `src/shared/db`.** Needs no lint change, but production code could then import test code and a development dependency.
- **All integration tests in `tests/`.** They would see only a feature's public API, so its repository functions could not be tested directly.

## Consequences

- A test that needs the database but lacks the `.integration` suffix fails, because no address is provided.
- No test may stop the shared container. To simulate an outage, a test blocks its own database.
- The template must have no open connection while it is copied.
- All files share one server and its connection limit. Each file closes its pools.
