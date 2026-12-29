# 0004. Purpose keys are derived from SESSION_SECRET

Status: Accepted

## Context

Three features need a secret key: the admin session (`access`), the signed visitor cookie (`chat`) and the IP HMAC (`usage`). The specs define only `SESSION_SECRET` and do not name a key for the IP HMAC. Using the same key directly for different purposes is bad practice.

## Decision

- `iron-session` uses `SESSION_SECRET` as its password.
- Other keys are derived with HKDF-SHA256 from Node's `crypto`, through one helper in `src/shared/lib`, with a fixed label per purpose: `visitor-cookie` and `ip-hash`.

## Alternatives considered

- **One variable per purpose.** Cleaner rotation, but two more secrets to create, store and document for a small demo.
- **Use `SESSION_SECRET` directly everywhere.** Mixes purposes under one key.

## Consequences

- No new variable or library.
- Rotating `SESSION_SECRET` signs the admin out, gives visitors new ids and resets the daily IP counters. The monthly cap is not affected.
