# Stage 06: Admin access

## Goal

Only the admin can manage documents and read conversations.

**Depends on:** 01

## Scope

**In:** login, logout, session, route protection, attempt limit.

**Out:** user accounts, roles, password recovery.

## Requirements

1. The password must be stored only as an Argon2id hash in `ADMIN_PASSWORD_HASH`.
2. The session must be an encrypted cookie: `HttpOnly`, `Secure` in production, `SameSite=Lax`, 8-hour lifetime.
3. Every admin page, route handler and Server Action must check the session on the server. Hiding a link or protecting only the layout is not enough.
4. A failed login must show one generic message.
5. After 5 failed attempts in 15 minutes from one IP, login must be blocked for 15 minutes.
6. State-changing route handlers must reject requests from another origin.
7. Admin pages must not be indexed or cached publicly.

## Install

```bash
npm i iron-session @node-rs/argon2
```

## Contract

```ts
login(password: string, ip: string): Promise<Result<void, "INVALID_CREDENTIALS" | "TOO_MANY_ATTEMPTS">>
logout(): Promise<void>
requireAdmin(): Promise<Result<AdminSession, "UNAUTHENTICATED">>
```

Pages redirect to `/admin/login`. API routes return 401.

Provide `npm run hash-password`, which reads the password from a prompt and prints the hash, so the password does not stay in the shell history.

## Acceptance criteria

- [ ] Correct password opens `/admin/documents`.
- [ ] Every admin page redirects when signed out.
- [ ] Every admin API returns 401 when signed out, tested directly and not through the UI.
- [ ] An edited cookie is rejected.
- [ ] The sixth attempt within 15 minutes is blocked.

## Tests

- Password check, expired session, attempt limit.
- One table-driven test that calls every admin route without a session.

## Suggested PRs

1. Session, login and logout.
2. Route protection, attempt limit and tests.

## Watch out for

- Next.js expands `$` in `.env` files, and Argon2 hashes are full of them. Escape each one as `\$` in `.env.local`. Do not escape values stored in Azure Key Vault.
- Attempts can live in memory because production runs one replica. They reset on restart. Record this in an ADR.
- Read the client IP from the last value of `X-Forwarded-For`, the one added by Azure. Earlier values can be forged.
