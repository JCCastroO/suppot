# 0024. Cloudflare Turnstile for the first message

Status: Accepted

## Context

Spec 09 requires a Cloudflare Turnstile check, verified on the server, for the first message of a conversation. It is a new service. A widget in the browser gives a token, and the server asks Cloudflare whether the token is valid. The widget belongs to spec 10.

## Decision

**Place.** The check is one function of the `usage` feature, `verifyVisitor`, exported by its `index.ts`. `chat` calls it from `openAnswer`, after the ownership check and before the reservation (ADR 0002). It has one caller, so it does not go in `src/shared`. There is no library: it is one `fetch`.

**Request.** `POST https://challenges.cloudflare.com/turnstile/v0/siteverify` with `secret` and `response` only.

| Topic | Choice |
|---|---|
| Time limit | 5 seconds, including the reading of the reply |
| Retries | None, so no `idempotency_key` |
| `remoteip` | Not sent. It is optional, and we do not pass on the address |
| `hostname`, `action` | Not checked. The allowed hostnames are set for the widget in Cloudflare |
| Cache | Never. Cloudflare rejects a token that was already used, but not always within the first seconds (see Consequences) |

**Token.** The body field `turnstileToken`. A missing or empty token, or one longer than 2,048 characters, is refused without a call. A follow-up needs none, and one that is sent is ignored.

**Failure.** Only a valid reply with `success: true` passes. Everything else, also a timeout, a network error or an unreadable reply, gives `BOT_CHECK_FAILED`. The log separates a refused token (warning) from a fault of ours or of Cloudflare, such as a wrong secret (error). It holds error codes, never the token or the secret.

**Configuration.** `TURNSTILE_SECRET_KEY` is required at server start. Scripts and `next build` do not need it. No value turns the check off. `.env.example` leaves it empty and names the test key in a comment, as a committed value could reach production.

**Test keys.** Local work and the end-to-end tests use Cloudflare's public test secret that always passes, `1x0000000000000000000000000000000AA`, with the token `XXXX.DUMMY.TOKEN.XXXX`. The server logs a warning once when a test secret is in use. It does not refuse one in production mode, because the end-to-end tests run a production build. Unit and integration tests replace `fetch`.

## Alternatives considered

- **Skip the check when the key is missing.** Easier locally, but a forgotten variable would silently remove the protection.
- **Let the visitor through when Cloudflare is unreachable.** Keeps the demo online, but contradicts "an error means refused" of spec 09.
- **An adapter in `src/shared`.** Useful with a second user, which does not exist.
- **A variable for the address of siteverify, so that end-to-end tests use a local stub.** No network in CI, but a wrong value in production would accept every token.
- **Another service, or a proof of work of our own.** The spec names Turnstile, and Cloudflare already hosts the DNS.

## Consequences

- While Cloudflare is unreachable, no new conversation can start. Existing ones continue.
- The end-to-end tests, which ADR 0015 kept free of outside services, now need Cloudflare for each first message. An outage fails them.
- An `.env.local` from before this change needs the variable, or the server answers every request with 500.
- With a test secret in production, the check protects nothing. The deployment must be checked for the warning (spec 15).
- Cloudflare's rejection of a used token is eventually consistent. Its documentation aims to reject at least 99% of repeats sent 5 seconds or more after the first validation, and says that repeats sent closer together may pass. We accept this: every question still counts toward the daily limits and the monthly cap. A table of used tokens would close the gap, at the price of a migration and a cleanup.
- The test keys, the token length and the reply fields were checked in Cloudflare's documentation on 2026-12-30. It does not say which HTTP status an error reply has.
- One token opens a conversation of up to a day's questions. The daily limits cover the rest.
