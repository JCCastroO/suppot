# Stage 03: CI workflow

## Goal

No PR reaches `main` with broken types, lint, tests, build or migrations.

**Depends on:** 01, 02

## Scope

**In:** GitHub Actions checks, branch protection, dependency updates.

**Out:** image publishing and deployment (stage 15).

## Requirements

1. The workflow must run on pull requests and on pushes to `main`.
2. It must use `npm ci` and the Node.js version from `.nvmrc`.
3. Permissions must be `contents: read` only.
4. A new push to a PR must cancel the previous run. Runs on `main` must not be cancelled.
5. CI must never call OpenAI or need real secrets.
6. `main` must require a PR and passing checks.
7. Third-party actions should be pinned to a commit SHA, with the version in a comment.

## Jobs

File: `.github/workflows/ci.yml`

| Job | Steps |
|---|---|
| `quality` | install, lint, type check |
| `test` | install, `npx vitest run` with Testcontainers |
| `migrations` | install, `npm run db:generate`, fail if `drizzle/` changed |
| `build` | install, `npm run build` |
| `docker` | build the image without pushing; added in stage 13 |
| `terraform` | `fmt -check`, `init -backend=false`, `validate`; added in stage 14 |

Current major versions: `actions/checkout@v7`, `actions/setup-node@v7`, `docker/build-push-action@v7`, `hashicorp/setup-terraform@v4`.

Detect missing migrations with:

```bash
npm run db:generate
test -z "$(git status --porcelain drizzle)"
```

## Acceptance criteria

- [ ] A PR with a type error fails `quality`.
- [ ] A PR with a failing test fails `test`.
- [ ] A schema change without a migration fails `migrations`.
- [ ] A clean PR passes, ideally in under 5 minutes.
- [ ] A direct push to `main` is rejected.
- [ ] A PR from a fork passes without secrets.

## Suggested PRs

1. `quality`, `test` and `build`.
2. `migrations`, branch protection and Dependabot for npm and GitHub Actions.

## Watch out for

- `git diff` alone ignores new files, so it misses a newly generated migration. Use `git status --porcelain`.
- Some schema changes, such as renames, make `drizzle-kit generate` ask a question, which does not work in CI. Generate them locally.
- If jobs become path-filtered, a skipped required check can block a PR forever. Keep the required checks always running.
