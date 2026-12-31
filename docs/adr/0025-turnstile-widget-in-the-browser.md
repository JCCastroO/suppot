# 0025. The Turnstile widget in the browser and its site key

Status: Accepted

## Context

The first message of a conversation needs a Turnstile token (ADR 0024). The browser gets it from a Cloudflare script and widget, with a site key that is public but differs per environment. One image must run everywhere, so the key cannot be fixed at build time (spec 13).

What matters here:

- A Client Component must not import another feature's `index.ts` (ADR 0006).
- With Cache Components, a variable that a page reads while it is prerendered is fixed in the build.
- A token is valid for 300 seconds and can be used once.
- Cloudflare may ask the visitor to solve a challenge. This can take longer than any short time limit.
- Cloudflare's documentation does not say whether `error-callback` fires on every automatic retry, or in which order the expiry and the automatic refresh are reported.
- `next/script` keeps a failed load in memory. A later mount with the same address does not try again (read in the source of 16.5.3).

## Decision

**Place.** The browser side is in `src/features/chat/ui`. Only the chat uses it. The server check stays in `usage`.

**Site key.** `TURNSTILE_SITE_KEY` is required at server start and has a config group of its own, so that the code of the page never holds the secret key. The page is static except for one component inside `<Suspense>`. It calls `await connection()`, then reads the key, and gives it to the chat panel as a property.

**Script.** A small loader of our own adds `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` once, when the chat panel mounts. After a failure it removes the script, and the next request for a token tries again.

**Token on demand.** The chat gets a token through one function:

```ts
getToken(signal: AbortSignal): Promise<Result<string, "BOT_CHECK_UNAVAILABLE">>
```

Each call renders a new widget and gives its token to that caller only. The widget is removed when the next call starts, after a failure or an abort, and on unmount. Nothing is kept for later, so there is no reset and no expired token to handle.

| Option | Value |
|---|---|
| `appearance` | `interaction-only` |
| `theme` | `light` |
| `retry`, `refresh-expired`, `refresh-timeout` | `never` |

**Time limit.** 10 seconds, including the loading of the script. The clock stops at `before-interactive-callback` and starts again from zero at `after-interactive-callback`. During a challenge, `timeout-callback` is the limit.

## Alternatives considered

- **The widget in `usage/ui`.** Next to the server check, but the chat panel could reach it only through `index.ts`, which is a server API. A second public entry would change ADR 0006 for one user.
- **`NEXT_PUBLIC_TURNSTILE_SITE_KEY`.** Keeps the page fully static, but fixes the key in the image.
- **A route that returns the key.** Keeps the page fully static, but adds a request and a public endpoint.
- **`next/script`.** No loader to write, but no second attempt after a failure without reloading the page.
- **A token prepared when the page opens.** The first question would not wait for the check. It needs rules for expired, used and refreshed tokens, and runs a check for visitors who never ask.
- **A React library for Turnstile.** A new dependency for a few calls.

## Consequences

- The first question waits for the check. How long is not measured. If it is too slow, a token can be prepared earlier behind the same function.
- `/` becomes partly prerendered. Its `Cache-Control` changes from `s-maxage=31536000` to `private, no-cache, no-store, max-age=0, must-revalidate`, so no shared cache keeps a page with an old key.
- An `.env.local` from before this change needs the variable, or the server answers every request with 500.
- A visitor whose browser blocks the script cannot start a conversation.
- A test site key works only with a test secret, and a real one only with a real secret. A mix refuses every first message.
- The Content Security Policy of spec 13 must allow `https://challenges.cloudflare.com` for scripts and frames.
- The test keys do not prove how real challenges behave. Check them after the first deployment.
