# 0015. End-to-end, accessibility and component tests

Status: Accepted

## Context

Spec 06 adds the first pages with a form, a session and redirects. Vitest runs in Node, without a browser, and does not support async Server Components. Specs 07, 10 and 12 need the same kinds of test. The tests must need no real secret, no OpenAI call and no change by a developer's `.env.local`.

## Decision

| Library | Kind | Use |
|---|---|---|
| `@playwright/test` | development | End-to-end tests, in Chromium only |
| `@axe-core/playwright` | development | Accessibility check on a real page |
| `@testing-library/react`, `@testing-library/dom` | development | Tests of Client Components by role and text |
| `jsdom` | development | DOM for the component tests |

Installed and checked on Node 24.19.0: `@playwright/test` 1.66.1 and `@axe-core/playwright` 4.14.1. The other three were added with the first component test, checked on Node 24.19.0, React 19.3.1 and Vitest 5.1.2: `@testing-library/react` 16.3.3, `@testing-library/dom` 10.4.2 and `jsdom` 31.3.0. jsdom 31.3.0 needs Node 24.15 or later in the Node 24 line.

All are pinned at install to an exact version, as in ADR 0009. The versions, and that they support Node 24, React 19 and Vitest 5, are checked when they are installed. The Next.js guide says that jsdom 31 needs Node 24.15 or later.

**End-to-end tests** are named `*.e2e.ts` and sit in `tests/e2e/`. Vitest does not match that name, so its configuration stays as it is. They see the app only over HTTP and import nothing from `src/`, where `server-only` would throw.

**Server under test.** Playwright runs `next build`, copies the static files and `public/` into the standalone output (`npm run standalone:assemble`) and starts its `server.js`, as the production image does (spec 13), on a port of its own and never reuses a running server. The host is `localhost`, because browsers accept a `Secure` cookie there without HTTPS.

**Environment.** `next build` reads `.env.local`, and `server.js` reads the copies of `.env` and `.env.production` that the build puts beside it, but a variable that is already set wins, even when it is empty, and the app treats an empty value as unset (ADR 0007). Being already set does not protect a value from change: when an env file names the same variable, `@next/env` applies `$` expansion to the value already set, once for each file that names it. An Argon2id hash does not survive that, and escaping its `$` would leave the backslashes when no file names it. So the harness also sets `__NEXT_PROCESSED_ENV`, with which `@next/env` loads no env file: the server gets the values as set, whatever the developer's files hold. The harness sets every variable named in `.env.example` to an empty value, and then its own values. `AI_PROVIDER` is `fake`. `DATABASE_URL` points to a closed port until a test needs a database, so the tests need no Docker. Replaced by [ADR 0019](0019-database-for-end-to-end-tests.md): each run now starts its own database, so `npm run test:e2e` needs Docker.

**Component tests** opt in to the DOM with the comment `// @vitest-environment jsdom` in their file. All other tests keep the Node environment.

**What to test where.** Rules and message mapping in Vitest. Cookies, redirects, response headers and accessibility in Playwright.

**CI** has a job `e2e`, which installs Chromium and runs `npm run test:e2e`.

## Alternatives considered

- **Cypress.** Comparable, but Playwright is the confirmed choice and is documented for Cache Components.
- **The development server.** Starts faster, but its caching, cookies and `Cache-Control` differ from production.
- **`.env.test`.** `next build` and `server.js` run in production mode and do not read it.
- **A Vitest project for components.** Separates them by file name, but adds configuration for a few files.
- **`happy-dom`.** Faster, but less complete. Speed does not matter here.
- **Vitest browser mode.** One runner for everything, but it does not run the Next.js server.

## Consequences

- `__NEXT_PROCESSED_ENV` is internal to Next.js, not a documented setting. It was checked on 16.5.3. A Vitest test loads the values of the harness with the installed `@next/env`, so an upgrade that changes this fails the test.
- The app is built twice in CI, in `build` and in `e2e`.
- axe finds only part of the accessibility problems. Keyboard use is tested separately.
- With Cache Components, pages already visited stay hidden in the DOM. Tests use `getByRole` or filter by visibility.
- `server.js` takes its host and port from `HOSTNAME` and `PORT`, not from command-line flags.
- Spec 07 must add a database to the harness. Done in [ADR 0019](0019-database-for-end-to-end-tests.md).
