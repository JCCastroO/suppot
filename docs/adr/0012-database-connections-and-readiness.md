# 0012. Database connections: migrations, pool and readiness

Status: Accepted

## Context

Migrations use `DATABASE_URL_DIRECT` and the app uses `DATABASE_URL`, which on Neon goes through a transaction pooler. `drizzle.config.ts` must validate its variable, but `src/shared/config` imports `server-only`, which throws outside Next.js. `next build` loads the route modules with no variables. Neon sleeps when idle, and a lost connection must not stop the process.

## Decision

**Configuration.** `parseEnv` and `ConfigError` move to `src/shared/config/env.ts`, and the database URL schemas to `src/shared/config/database.ts`. Neither imports `server-only` or holds a value. `src/shared/config/index.ts` stays server-only, re-exports the first two, and adds the `DATABASE_URL` group to the runtime groups. `drizzle.config.ts` imports the two files with relative paths. This refines ADR 0007.

**Migrations.** `drizzle.config.ts` loads `.env.local` with Node's `process.loadEnvFile`, which keeps variables that are already set. It requires `DATABASE_URL_DIRECT` for every command except `generate`.

**Pool.** `src/shared/db/client.ts` exports `getPool()` and `getDb()`. The pool is created on first use and stored on `globalThis` in every environment: hot reload evaluates the module again, and a production build may hold more than one copy of it.

| Setting | Value | Reason |
|---|---|---|
| `connectionTimeoutMillis` | 5000 | The default waits forever. Also covers waiting for a free connection |
| `idleTimeoutMillis`, `max` | defaults (10 s, 10) | Idle connections close, so Neon can sleep |
| `statement_timeout`, `options` | not set | Sent as startup parameters, which a transaction pooler can reject |

The pool logs its `error` event, which reports a lost idle connection. Each new client also gets an `error` listener, because the pool stops listening while a client is checked out, for example inside a transaction, and an unhandled `error` event ends the process.

**Readiness.** `src/shared/db/health.ts` exports `checkDatabase()`. It runs `select 1` with a 3-second limit, logs a failure, and returns a `Result` with `SERVICE_UNAVAILABLE`. The route only maps the result.

**Import direction inside `shared`:** `config` <- `lib` <- `db`. `config` and `lib` never import `db`.

## Alternatives considered

- **Export a ready-made `db` constant.** Shorter to use, but it reads the environment on import and breaks `next build`.
- **Store the pool on `globalThis` in development only.** Common advice, but it relies on production loading the module once.
- **A second Zod schema inside `drizzle.config.ts`.** No move, but the rules and the safe error message exist twice.
- **`select 1` in the route handler.** Fewer files, but routes hold no data access.
- **A health feature slice.** No business rule justifies one.

## Consequences

- Repository functions call `getDb()` when they run, never at module level.
- Tests set `DATABASE_URL` before the first call to `getDb()`.
- A script must end the pool before it exits. Shutdown on `SIGTERM` is added in spec 13.
- `/api/health/ready` is public and wakes Neon, so it is not used as a probe (spec 13).
- Lint does not check the direction inside `shared`; review does.
