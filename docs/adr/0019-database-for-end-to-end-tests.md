# 0019. A database for the end-to-end tests

Status: Accepted

## Context

ADR 0015 points `DATABASE_URL` to a closed port and leaves the database to spec 07. The end-to-end tests now need PostgreSQL with pgvector and the migrations.

The address of a container is known only after it starts, and the app needs it as a variable. In Playwright 1.66.1, the top-level `webServer` starts before `globalSetup`. The `webServer` of a project starts after `globalSetup` and stops before its teardown.

## Decision

**Order.** The server moves from the top level to the `chromium` project. `globalSetup` starts the container, applies the migrations of `drizzle/` and sets `DATABASE_URL` in `process.env`, which the server inherits. The function it returns removes the container, after the server has stopped.

**Environment.** The server's `env` still empties every variable of `.env.example`, except `DATABASE_URL`, because a value there would win over the inherited one. The setup always replaces the value from the developer's shell, or fails.

**Shared code.** Starting the container and migrating move to one helper in `tests/support/`, used by the global setups of Vitest and Playwright. Each run has its own container on a random port.

**Isolation.** The app has one server and so one database. Playwright runs with `workers: 1`, so tests never run at the same time. A test that needs data resets the database first and inserts its rows with SQL.

**Protection.** The helper that resets and inserts reads the address from `E2E_DATABASE_URL`, which only the setup sets. It throws without it, so it cannot empty another database.

## Alternatives considered

- **A script that starts the container and then the server, as the `webServer` command.** Works with the top-level server, but on Windows Playwright kills the process tree, so the script could not remove the container.
- **A fixed port.** The address is known early, but it can be taken, and the top-level server would still start first.
- **The database of `compose.yaml`.** Already there for development, but the tests would delete the developer's data.
- **One worker only for the tests with data, in a second project.** Faster, but the split must be kept right as more pages read the database.
- **A server and a database per worker.** Real isolation, but much more to start and configure.

## Consequences

- `npm run test:e2e` needs Docker, on development machines and in CI. The Ubuntu runner of GitHub has it.
- This replaces the closed port, and "the tests need no Docker", of ADR 0015.
- The tests run one after another. If that becomes slow, the second project is the next step.
- If the run is killed, Testcontainers removes the container a little later.
- Spec 13 changes only the command of the server.
