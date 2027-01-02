# Stage 13: Production container

## Goal

One small image that runs the same way locally and on Azure.

**Depends on:** 01. Best done after 10.

## Scope

**In:** Dockerfile, standalone build, health checks, graceful shutdown, security headers.

**Out:** registry publishing and hosting.

## Requirements

1. `next.config.ts` must use `output: "standalone"`.
2. The Dockerfile must be multi-stage: dependencies, build, runtime.
3. The base must be `node:<version>-slim`, with the same version as `.nvmrc`.
4. The container must run as a non-root user and listen on `0.0.0.0:3000`.
5. No secret may be in the image, its layers or its build arguments.
6. Migrations must not run when the container starts.
7. On `SIGTERM`, the app must stop accepting connections, finish running requests and `after()` tasks, and then exit, which closes its database connections ([ADR 0029](../adr/0029-shutting-down.md)).
8. The app must send a Content Security Policy that allows Turnstile, plus `X-Content-Type-Options`, `Referrer-Policy` and protection against framing.

## Runtime files

Copy from the build stage:

```text
.next/standalone  -> ./
.next/static      -> ./.next/static
public            -> ./public
```

Start with `node server.js`.

The build stage also bundles the command that deletes old conversations into
`commands/delete-old-conversations.js`, run with `node` instead of the server
([ADR 0028](../adr/0028-deleting-old-conversations.md)).

`.dockerignore` must exclude `.git`, `.env*`, `node_modules`, `.next`, `infra`, `docs` and tests.

## Health checks

| Probe | Path |
|---|---|
| Startup and liveness | `/api/health` |
| Readiness | `/api/health` |
| Manual and post-deploy check | `/api/health/ready` |

Do not use the database check as a probe. Neon Free limits compute hours, and constant probes would keep it awake.

## CI

Add the `docker` job from stage 03: build for `linux/amd64` without pushing, start the container and call `/api/health`.

## Acceptance criteria

- [ ] The image builds from a clean clone.
- [ ] The container answers `/api/health` in under 5 seconds.
- [ ] `docker run --rm <image> id -u` does not print 0.
- [ ] Login works in the container, which proves that the native Argon2 module was included.
- [ ] A PDF can be processed inside the container with 1 GB of memory.
- [ ] `docker history` shows no secret.
- [ ] With no open request, `docker stop` finishes in under 10 seconds.

## Suggested PRs

1. Dockerfile, standalone build and CI job.
2. Shutdown and security headers.

## Watch out for

- Argon2 uses a native binary. Install dependencies inside the image, never copy `node_modules` from your computer.
- `NEXT_PUBLIC_` values are fixed at build time. Pass the Turnstile site key from the server at runtime instead.
