# 0009. Libraries for the database driver, database tests and scripts

Status: Accepted

## Context

ADR 0008 chose Drizzle, which needs a PostgreSQL driver. Spec 02 requires integration tests against a real pgvector database, and spec 05 adds a command-line import written in TypeScript.

## Decision

| Library | Version | Kind | Use |
|---|---|---|---|
| `pg` | 8.23.1 | runtime | PostgreSQL driver and connection pool |
| `@types/pg` | pinned at install | development | Types for `pg` |
| `@testcontainers/postgresql` | pinned at install | development | Starts `pgvector/pgvector:pg18` for tests |
| `tsx` | pinned at install | development | Runs TypeScript files in `scripts/` |

"Pinned at install" means the exact version, without a range, in `package.json`.

`tsx` is installed with spec 02 and first used in spec 05. A script that imports server code reaches `server-only`, which throws in plain Node. It resolves to an empty module under the `react-server` condition, so such a script runs with `tsx --conditions=react-server`.

## Alternatives considered

- **`postgres` (postgres.js).** Smaller, but it prepares statements by default, which needs care behind a transaction pooler such as Neon's. `pg` is also on the list of packages that Next.js does not bundle.
- **`@neondatabase/serverless`.** Made for edge runtimes and tied to Neon. The app runs on Node, and local development uses plain PostgreSQL.
- **The Compose database for tests.** No library, but tests would share a database with development data and depend on a manual step.
- **PGlite (PostgreSQL in WebAssembly).** No Docker, but it does not offer the several real connections that the locking and limit tests need.
- **Node's own TypeScript support for scripts.** It does not resolve the `@/*` alias or extensionless imports.

## Consequences

- Docker must run to execute the integration tests, locally and in CI.
- `pg` returns `bigint` and `numeric` as strings. Drizzle converts mapped columns, but raw SQL expressions need an explicit conversion.
