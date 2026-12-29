# 0006. Vertical Slice architecture

Status: Accepted

## Context

The app has four areas with little shared behaviour: the help documents, the answers, the limits and cost, and the admin session. Spec 01 requires the folder structure and the direction of dependencies to be enforced automatically, so that they do not depend on review alone.

## Decision

The code is organised in vertical slices, with dependencies in one direction: `app -> features -> shared`.

| Folder | Holds | May import |
|---|---|---|
| `src/app` | Routing only | itself, features, `shared` |
| `src/features/<name>` | One slice: UI, server logic and data access | its own files, `shared`, and the features in ADR 0001 |
| `src/shared` | Database client and schema, OpenAI adapter, configuration, common helpers and UI | `shared` |

- `index.ts` is the public API of a slice. Other code imports `@/features/<name>`; inside a slice, imports are relative.
- `index.ts` is a server API. Pages may import a slice's Client Components through it, but a Client Component must not import another feature's `index.ts`.
- `src/instrumentation.ts` and `scripts/` may import features and `shared`. `tests/` may also import `app`, root files and `src/instrumentation.ts`. All three reach a feature only through its `index.ts`.

ESLint enforces the table: `boundaries/dependencies` disallows everything that no policy allows, `boundaries/no-unknown-files` rejects a file under `src/`, `scripts/` or `tests/` that has no place above, and `no-restricted-imports` blocks `@/features/*/*`.

## Alternatives considered

- **Layers by technical role** (`components/`, `services/`, `repositories/`). One change touches every folder, and nothing states which areas may depend on each other.
- **Clean or hexagonal architecture in each feature.** Adds interfaces and mapping with no current need. The provider adapter and repository functions cover the boundaries that exist.
- **One package per feature.** Stronger isolation, at the price of workspace tooling for a single app.

## Consequences

- A new top-level folder under `src/`, or a new file directly in it such as `proxy.ts`, fails lint until `eslint.config.mjs` gives it a place.
- Tests of a feature's internal code sit inside that feature; tests in `tests/` see only its public API.
- Lint does not check the Client Component rule above; review does.
