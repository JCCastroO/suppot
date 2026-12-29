# Stage 01: Project setup and architecture

## Goal

A running Next.js app whose folder structure and dependency rules are enforced automatically.

**Depends on:** none

## Scope

**In:** dependencies, folders, lint rules, configuration validation, `Result` type, logging, error mapping, test runner, first ADRs.

**Out:** database, OpenAI, authentication, visual design.

## Requirements

1. The app must use the App Router, TypeScript strict mode, Tailwind CSS and the `@/*` alias. If it is already scaffolded, keep it and apply only the missing parts.
2. `.nvmrc` must pin one Node.js major version, used locally, in CI and in Docker. Use 24 or 22.
3. `src/app` must contain routing only.
4. Lint must fail when `shared` imports a feature, or when code imports a feature's internal file.
5. Environment variables must be validated with Zod in one server-only module. A missing or invalid value must name the variable and never print its value.
6. Expected failures must use a `Result` type. Exceptions are for bugs and infrastructure failures.
7. Logs must be structured JSON with a request id.
8. API errors must share one shape and never expose internal details.

## Install

```bash
npm i zod pino server-only
npm i -D @types/node@24 vitest eslint-plugin-boundaries
```

`create-next-app` installs `@types/node` 20, which conflicts with Vitest 5. Upgrade it first or in the same command. Match its major to `.nvmrc`.

Install the other libraries in the stage that uses them.

## Folder structure

```text
src/
  app/                    routing only
    (public)/page.tsx     chat
    admin/                admin pages
    api/                  route handlers
  features/
    knowledge/            PDF -> chunks -> search
    chat/                 question -> answer with sources
    usage/                limits and cost
    access/               admin session
      index.ts            public server API of the slice
      server/             use cases and repositories
      ui/                 components
  shared/
    config/               validated environment
    db/                   client and schema
    ai/                   OpenAI adapter
    lib/                  Result, logger, errors
    ui/                   common components
docs/adr/
tests/                    helpers and fixtures
```

Inside a feature, use relative imports. From outside, use `@/features/<name>`.

## Contracts

```ts
type Result<T, E extends string = string> =
  | { ok: true; value: T }
  | { ok: false; error: { code: E; message: string } };
```

```json
{ "error": { "code": "DOCUMENT_TOO_LARGE", "message": "The file is larger than 10 MB.", "requestId": "..." } }
```

| Situation | Status |
|---|---|
| Invalid input | 400 |
| Not signed in | 401 |
| Not found | 404 |
| File too large | 413 |
| Limit reached | 429 |
| Unexpected failure | 500 |
| Dependency unavailable | 503 |

## Lint rules

- `boundaries/dependencies` with `default: "disallow"`:
  - `app` may import `app`, `feature`, `shared`
  - `feature` may import `feature`, `shared`
  - `shared` may import `shared`
- `no-restricted-imports` with the pattern `@/features/*/*`.

In version 7 the plugin uses `policies` and object selectors. Older examples with `element-types` and `rules` are deprecated.

## Acceptance criteria

- [ ] `npm run dev` serves a page.
- [ ] `npm run lint`, `npx tsc --noEmit`, `npx vitest run` and `npm run build` pass.
- [ ] A temporary import from `shared` to a feature fails lint.
- [ ] A temporary import of `@/features/knowledge/server/x` from `chat` fails lint.
- [ ] Starting without a required variable fails with the variable's name.

## Tests

- `Result` helpers.
- Error mapping: known code gives the right status; unknown error gives a generic 500.
- Environment validation: valid, missing and malformed values.

## Suggested PRs

1. Dependencies, Node version, scripts, Vitest.
2. Folder structure and lint rules.
3. Configuration, `Result`, errors and logger.
4. ADRs: Vertical Slice; Drizzle over Prisma; Zod for validation.

## Watch out for

- The scaffold enables `cacheComponents`. With it, `export const dynamic = "force-dynamic"` breaks the build. For request-time code, use `await connection()` from `next/server`.
- `server-only` must be aliased to an empty module in the Vitest config.
- Do not require production secrets at build time. Validate when the server starts or on first use.
- `next/font/google` downloads fonts during the build. Use `next/font/local` if builds must work offline.
