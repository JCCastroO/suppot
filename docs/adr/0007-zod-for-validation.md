# 0007. Zod for validating external input

Status: Accepted

## Context

Environment variables, request bodies, form data and provider responses reach the app as untyped values. Spec 01 requires the environment to be validated with Zod in one server-only module, and a failure must name the variable without printing its value.

## Decision

`zod` 4.6.7 validates all external input.

For the environment, `src/shared/config` holds every schema. Each group of variables has one getter, built with `configGroup`, that parses on first use and caches the result. `register()` in `src/instrumentation.ts` calls the getters of all runtime groups at server start. `next build` does not call `register()`, so it needs no variable.

A failure throws `ConfigError`, built from variable names only. Zod's messages are not passed on, because they may quote the input. An empty value counts as unset.

## Alternatives considered

- **Hand-written checks.** No dependency, but types and parsing are written twice for each input.
- **Valibot.** Smaller bundle, which matters little for server-side validation.
- **One schema for the whole environment.** A script would need every variable of the app to read one.

## Consequences

- Types are inferred from the schemas.
- A new getter used by the server must also be added to the runtime groups, or it is checked only at first use.
