# 0017. How admin pages, route handlers and Server Actions are protected

Status: Accepted

## Context

Every admin page, route handler and Server Action must check the session on the server, and state-changing handlers must reject other origins (spec 06). Specs 07 and 12 add more of each, and a forgotten check must not go unnoticed.

Cache Components changes how a page can do this. Reading a cookie outside `<Suspense>` is a build error. The prerendered shell is sent first with status 200, so a redirect decided by the page cannot be an HTTP 3xx, even with `instant = false`. Next.js sends the redirect inside the stream instead.

## Decision

**Pages.** The page itself calls `requireAdmin()`, in a component inside `<Suspense>`, and redirects to `/admin/login` without a session. A layout never does the check, because client navigation does not render it again. Everything the page shows, including its heading, comes after the check. The fallback is a neutral loading text without `<main>` or `<h1>`, because it is sent to everyone. The streamed redirect is accepted as "redirects".

**Route handlers.** Every admin handler is wrapped in `adminRoute`, exported by `@/features/access` and built on `route`. It checks in this order:

1. Without a session: 401 with the existing code `UNAUTHORIZED`. `UNAUTHENTICATED` stays internal to the `Result` of `requireAdmin`.
2. For every method except `GET`, `HEAD` and `OPTIONS`: 403 `FORBIDDEN` unless `Origin` is present and its host and port match the request's host.

The request's host is the first value of `X-Forwarded-Host`, or `Host` without it. This is the rule that Next.js applies to Server Actions, so both accept and reject the same origins behind a proxy. A page on another site cannot set either header without a CORS preflight, which the app does not allow.

**Server Actions.** Each one calls `requireAdmin()` first, except sign-in. They live in files that start with `"use server"`, never inline in a component. Next.js does the origin check.

**Proof.** Tests find the files instead of relying on a list. Everything under `src/app` counts as admin unless it is in a short list of public routes, and every Server Action needs the check unless it is listed as public. A new route is therefore covered without touching the tests, and a new public route is visible in review.

- Vitest checks that each admin page and Server Action calls `requireAdmin`, and calls each method of each admin route handler without a session.
- Playwright opens each admin page without a session on the production build.

**Headers.** `next.config.ts` sets `X-Robots-Tag` and `Cache-Control: no-store` for `/admin/:path*`. A static page such as the login page would otherwise allow shared caches to keep it for a year. Next.js keeps a `Cache-Control` that is already set by the configuration.

## Alternatives considered

- **`proxy.ts`.** Gives a real 307 and one central place, but it is a second check that does not replace the one in the page, runs on more requests, and needs a new place in the architecture (ADR 0006).
- **The check in an admin layout.** Written once, but the page's content can be requested without it.
- **Comparing `Origin` with `Host` only.** Stricter, but could reject the real site behind a proxy while Server Actions still work.
- **`Sec-Fetch-Site`.** Needs no host, but the spec asks about the origin, and old browsers do not send it.
- **CSRF tokens.** Not needed with `SameSite=Lax` and the origin check.
- **Calling Server Actions over HTTP in the shared test.** Needs action ids from the build output. Each action's own test covers its behaviour.

## Consequences

- Signed-out visitors briefly see the loading text. A tool that reads only the status sees 200.
- The test for pages and actions reads the source. It proves that the call is there, not that its result is used. Playwright proves that for pages, and each action's own test for actions.
- Spec 07 wraps `/api/documents` with `adminRoute`. Spec 08 adds `/api/messages` to the public list.
- The host that Azure forwards is not verified. A wrong one would break sign-in as well, so it shows at the first deployment.
- The scheme is not compared, because the app does not see HTTPS behind the ingress.
