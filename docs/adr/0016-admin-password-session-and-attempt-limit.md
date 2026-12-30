# 0016. Admin password, session and attempt limit

Status: Accepted

## Context

Spec 06 has one admin, with a password stored as an Argon2id hash, an encrypted session cookie that lasts 8 hours, and a block after 5 failed attempts from one IP. It does not set the hash parameters, say what logout means for a copied cookie, or define how attempts are counted. Production runs one replica with 0.5 vCPU and 1 GiB of memory, behind the Azure Container Apps ingress only.

## Decision

**Libraries.** Both are runtime dependencies at an exact version. Only `src/features/access` uses them.

| Library | Version | Use |
|---|---|---|
| `@node-rs/argon2` | 2.2.2 | Hashes and verifies the password |
| `iron-session` | 9.1.1 | Encrypts and signs the cookie, with `sealData` and `unsealData` |

The versions come from the spec overview, which tested them on Node 22. They are confirmed on Node 24 at install. Next.js already leaves `@node-rs/argon2` out of the bundle.

**Password.** Argon2id with 19 MiB of memory, 2 iterations and parallelism 1, set in code and not left to the library's defaults. Verification reads the parameters from the hash, so changing them does not break an existing hash. A password has 12 to 256 characters. `npm run hash-password` enforces both limits; sign-in enforces only the upper one.

**Configuration.** `ADMIN_PASSWORD_HASH` and `SESSION_SECRET` are two groups, both checked at server start (ADR 0007). The hash must match the complete Argon2id format, not only its prefix. This also catches a hash damaged by `$` expansion, and one that was stored with its `\$` escapes. `.env.example` leaves both empty: a committed sample could reach production.

**Session.** Stateless. The cookie holds only its expiry time, set to 8 hours after sign-in and never renewed. The server checks that time itself. The library's `ttl` and the cookie's `Max-Age` are set to 8 hours too, but the rule does not depend on them: `Max-Age` binds only the browser, and the library's tolerance and default are its own. The content is validated with Zod. A cookie that cannot be opened for any reason means "not signed in".

`cookies()` is called before the current time is read and outside any `try`, because Next.js uses it to stop prerendering. Reading never writes the cookie, which Server Components cannot do.

**Attempts** are kept in memory, per IP, in a store on `globalThis`, because a production build may hold more than one copy of a module (ADR 0012).

- An attempt takes a place before the hash is verified. Running attempts plus recent failures are never more than 5, so simultaneous requests cannot pass the limit.
- A failure counts for 15 minutes. The fifth one blocks the IP for 15 minutes from that moment. Attempts while blocked are refused without verification and do not extend it.
- A success clears the IP. An exception during verification frees the place and does not count as a failure.
- Expired entries are removed when an attempt arrives. There is no timer.

**Client IP.** The last value of `X-Forwarded-For`, which the ingress adds. A value that is missing or is not an IP address becomes one shared `unknown`, so an unexpected format blocks too much rather than nothing.

## Alternatives considered

- **Sessions in the database.** Real revocation, but adds a table and a query per request for one user.
- **`getIronSession`.** Handles the cookie too, but ties expiry to the library's own rules and hides when the cookie is written.
- **A signed token (JWT) with `jose`.** Not encrypted by default, and the spec asks for encryption.
- **`scrypt` from Node.** No native dependency, but the spec requires Argon2id.
- **Attempts in PostgreSQL.** Survives a restart and allows more replicas, but neither is needed, and an attack would keep Neon awake.
- **A limit for all IPs together.** Stops an attacker with many addresses, but lets anyone lock the admin out.

## Consequences

- Logout removes the cookie from the browser. A copy of it works until its 8 hours end, also after a password change. Changing `SESSION_SECRET` ends every session, with the effects listed in ADR 0004.
- A restart, a deployment or a scale to zero resets the attempts. More than one replica would give each its own count.
- An attacker with many addresses gets 5 attempts from each. The password length is the defence.
- People behind the same IP share the count. A correct password sent while 5 attempts are being verified is refused.
- The app does not start correctly without both variables. `next build` and the scripts do not need them.
- The native module must be in the container image (spec 13).
- The format of `X-Forwarded-For` in Azure is not verified. Check it after the first deployment: if it does not end in a plain IP address, all visitors share one count.
