# 0005. Libraries for logging, server-only code, tests and boundary lint

Status: Accepted

## Context

Spec 01 needs structured JSON logs, a guard that keeps server modules out of client bundles, a test runner and lint rules for the dependency direction. The scaffold provides none of them. Zod gets its own ADR with the configuration task.

## Decision

| Library | Version | Kind | Use |
|---|---|---|---|
| `pino` | 10.4.0 | runtime | Structured JSON logs |
| `server-only` | 0.0.1 | runtime | Fails the build when a server module reaches a client component |
| `vitest` | 5.1.2 | development | Unit tests |
| `eslint-plugin-boundaries` | 7.4.5 | development | Enforces `app -> features -> shared` |

Vitest replaces `server-only` with an empty module, because the real package throws outside a React Server Components build.

The Geist fonts are not a dependency. The two variable `.woff2` files and their SIL Open Font License are copied from the `geist` 1.10.0 npm package into `src/shared/ui/fonts/` and loaded with `next/font/local`, so builds need no font download.

## Alternatives considered

- **`console.log` with `JSON.stringify`.** No dependency, but levels, request-bound child loggers and redaction would be written by hand.
- **Jest.** Needs a transform setup for TypeScript and ES modules.
- **`no-restricted-imports` only.** Catches deep import paths, but cannot express which layer or feature may import which.
- **The `geist` package as a dependency.** Gets updates through npm, but adds a runtime dependency for two files.

## Consequences

- Vitest 5 needs Node `^22.12.0` or `^24.0.0` or later, and `@types/node` 22 or 24 and later. `.nvmrc` pins 24.
- Font updates are manual.
