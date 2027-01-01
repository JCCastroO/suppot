# 0029. Shutting down

Status: Accepted

## Context

Spec 13 says that on `SIGTERM` the app must stop accepting requests and close the database pool, and that `docker stop` finishes in under 10 seconds. An answer or an import can run for much longer than that, and both need the database until their last step.

What Next.js 16.5.3 does, read in its source (`start-server.js`, `next-server.js`, `after/awaiter.js`):

1. On `SIGTERM` it calls `server.close()` and waits for it. No new connection is accepted, and open ones finish.
2. It then waits for all `after()` tasks.
3. It then calls `process.exit(143)`. It has no deadline.

- The app cannot add a step between 2 and 3. An internal list of close listeners exists, but the app cannot reach it, and its listeners run at the same time as the wait for `after()`.
- Step 1 waits for **connections**, not for handlers. When the browser has left, its handler is waited for only if it used `after()`. Answers do (ADR 0020). **Imports do not**, although ADR 0018 promises that an import goes on without its browser. Today a shutdown can kill such an import, and uploads are then refused for up to 10 minutes (ADR 0003).

What `pg` 8.23.1 does:

- `pool.end()` lets clients in use finish. Later calls to `connect()` are rejected, and calls already waiting for a client are never served: they fail after 5 seconds.
- `pool.end()` resolves when the pool has let go of its clients, not when their sockets have closed.
- Our `closePool()` also forgets the pool, so the next query would open a new one that nobody closes.

## Decision

**The end of the process closes the pool.** The app has no signal handler and does not call `closePool()` on shutdown. Next.js exits only after steps 1 and 2, so the order is guaranteed without code of ours. The operating system then closes the sockets. No registered work is running, so no query is cut off.

This narrows requirement 7 of spec 13 to: "On `SIGTERM`, the app must stop accepting connections, finish running requests and `after()` tasks, and then exit, which closes its database connections."

**Work that must outlive its browser is registered with `after()`.** `uploadDocument` starts the import, registers it, and then waits for it as before. The registered promise never rejects, because Next.js would print the error without our logger (ADR 0020). The handler still sees the error.

**The image** starts `node server.js` directly, in the exec form, so that Node receives the signal. `NEXT_MANUAL_SIG_HANDLE` is never set, because it turns steps 1 to 3 off.

**Time.**

| What | Limit |
|---|---|
| The app | No deadline of its own |
| A container with no open request | Under 10 seconds, the default of `docker stop` |
| Azure Container Apps | `terminationGracePeriodSeconds = 300`, set by spec 14 |

300 is the longest work plus a margin:

| Work | Longest time |
|---|---|
| Import | 230 s (ADR 0018), then saving its end |
| Answer | About 160 s: bot check 5, embedding with two retries 95, model 60. Database time is extra |
| Kept-alive connection after its last response | About 5 s, the default of Node |

It is a maximum. A container with nothing to finish still stops at once.

**CI** starts the container with a database, calls `/api/health/ready`, runs `docker stop`, and requires the exit code to be exactly 143. That code is only set at the end of step 3. A container that was killed after 10 seconds has 137.

## Alternatives considered

- **Replace `process.exit` after `SIGTERM`, so that it ends the pool first.** The only option found that closes the pool explicitly and in the right order, in about ten lines. But it changes a global function, depends on an internal detail of Next.js, and needs its own time limit in case the database does not respond. It gains a log line and a polite goodbye to the database. This is the fallback if the owner wants the pool closed explicitly.
- **End the pool in a `SIGTERM` listener.** Runs at the start of the shutdown. Queries waiting for a client fail, and later ones open a second pool.
- **End the pool in the `exit` event.** The order is right, but that event cannot wait for anything, so a log line that says "closed" would be a guess.
- **`NEXT_MANUAL_SIG_HANDLE`.** We would have to rebuild the draining, without access to the HTTP server or to the `after()` tasks.
- **Our own server file.** Gives full control, but replaces the `server.js` of the standalone build and must be kept equal to it.
- **Our own `waitUntil`, through the request context of Next.js.** Lets us count `after()` tasks, but Next.js then stops waiting for them and would exit first.
- **A grace period of 240 seconds.** Equal to the request limit of Azure, so an import that ends at its limit has almost no time to save.

## Consequences

- No new code for signals, and no new library.
- No log line says that the pool was closed. The exit code shows that the shutdown was complete.
- PostgreSQL sees the connections close without a goodbye message. They are idle by then, so nothing is rolled back.
- Requests without `after()` whose browser left can still be cut off. They are short, and an open transaction is rolled back.
- A connection that stays open can still send a request during the shutdown, and a client that opens one and sends nothing may hold the shutdown until the platform kills the process. The second case is known from Node and was not tested here.
- Stopping a local container during an answer needs `docker stop -t 300`.
- After a deployment, the old version can run for up to 5 more minutes beside the new one. ADR 0003 and compatible migrations (spec 15) already allow that.
- A Next.js update can change the order. CI notices a shutdown that no longer exits with 143, but not one that stops waiting for `after()`. Repeat the manual check of spec 13 after an update.

**To confirm in spec 14:** that Azure Container Apps accepts 300. Its reference gives a default of 30 seconds and states no maximum. The argument in `azurerm` is `termination_grace_period_seconds`, in the `template` block.
