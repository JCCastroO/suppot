This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `src/app/(public)/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Database

Local development uses PostgreSQL with pgvector in Docker (`compose.yaml`).

1. Copy the variables of `.env.example` into `.env.local`.
2. Start the database: `npm run db:up`. It returns when PostgreSQL accepts
   connections.
3. Apply the migrations: `npm run db:migrate`. It connects with
   `DATABASE_URL_DIRECT`.
4. Before starting the app, set the two variables of
   [Admin access](#admin-access) and the two of [Bot check](#bot-check).

`docker compose down` stops the database and keeps its data.
`docker compose down -v` also deletes the data.

### Migrations

Change `src/shared/db/schema.ts`, then run `npm run db:generate`. It needs no
database. The migrations are in `drizzle/`. The `migrations` check of CI fails
when a schema change has no migration.

- When `db:generate` asks a question, as it does for renames, generate the
  migration locally and commit it. CI cannot answer.
- Never edit an applied migration. A fix is a new migration.
- If another branch with a migration is merged before yours, delete your
  migration and regenerate it on top of the merged one. Otherwise Drizzle
  skips it on a database that already has the newer one. Deleting it means
  removing its SQL file, its snapshot in `drizzle/meta/` and its entry in
  `drizzle/meta/_journal.json`. For a custom migration, copy your hand-written
  SQL back into the new file.
- `db:migrate` exits with no error text when the server is unreachable, so
  check that `db:up` ran.

### Health endpoints

The app needs valid configuration, such as `DATABASE_URL`. Without it, the
server logs the variable name and answers every request with 500, but the process keeps running. The app
does not need `DATABASE_URL_DIRECT`.

- `GET /api/health` returns 200 while the app runs. It does not use the
  database.
- `GET /api/health/ready` returns 200 when the database answers, and 503 when it
  does not.

## AI provider

`AI_PROVIDER` selects who computes embeddings and writes answers:

- `fake`, as set in `.env.example`: a deterministic provider for tests and for
  local work. It needs no key and makes no network call. Its answers are fixed
  text.
- `openai`, the default when the variable is unset: needs `OPENAI_API_KEY`.

To switch to OpenAI, set `AI_PROVIDER=openai` and `OPENAI_API_KEY` in
`.env.local`, and restart the server. Then import the documents again into an
empty database: vectors of the two providers are not comparable. The same applies
when switching back.

| Variable | Default | Accepts |
|---|---|---|
| `AI_PROVIDER` | `openai` | `openai`, `fake` |
| `OPENAI_API_KEY` | none | Required when the provider is `openai` |
| `OPENAI_ANSWER_MODEL` | `gpt-6-luna` | An answer model of the price table |
| `OPENAI_REASONING_EFFORT` | `none` | `none`, `low`, `medium`, `high` |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | An embedding model of the price table |

The price table is `src/shared/ai/prices.ts`. The server reports a missing or
invalid variable at start, by name. An `.env.local` from before these variables
needs `AI_PROVIDER=fake` or a key.

### OpenAI account setup

1. In the OpenAI dashboard, create a project for Suppot only, and an API key in
   that project. Do not share the key with other apps.
2. Buy the minimum credit and turn **auto-reload off**. The balance is then the
   final spending limit: when it is used up, calls fail with
   `QUOTA_EXHAUSTED`.
3. Put the key in `.env.local` as `OPENAI_API_KEY`, and set
   `AI_PROVIDER=openai`. Never commit the key.

### Checking the connection

`npm run ai:check` calls the real API with the settings of `.env.local`, at a
cost of a fraction of a cent. It embeds two fixed texts and streams one answer,
and prints the vector lengths, the text and the usage of both calls.
`npm run ai:check -- --cancel` aborts the answer after its first text. It stops
with a message when the provider is the fake. It is not part of the tests or of
CI.

## Admin access

The server needs two more variables. **An `.env.local` from before them needs
both, or the server answers every request with 500.** `npm run build` and the
`ingest`, `search` and `ai:check` commands need neither.

Sign in at `/admin/login`. It opens the [documents page](#documents-page).

| Variable | Value |
|---|---|
| `ADMIN_PASSWORD_HASH` | The Argon2id hash of the admin password, made by `npm run hash-password` |
| `SESSION_SECRET` | At least 32 random characters |

### The password hash

```bash
npm run hash-password
```

It asks for the password twice, without showing it, and needs no variable. The
password has 12 to 256 characters and is not trimmed. It is never given as an
argument, so that it stays out of the shell history. It prints the hash twice:

- **For `.env.local`**, a whole `ADMIN_PASSWORD_HASH=` line in which every `$` is
  written as `\$`. Next.js expands `$` in env files, so an unescaped hash is
  damaged and reported as invalid.
- **For Azure Key Vault or a process environment variable**, the hash as it is.
  Do not escape it there: nothing removes the `\` again.

### The session secret

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Put the output in `.env.local` as `SESSION_SECRET`. It has no `$`, so it needs no
escaping.

### Admin route handlers

Every new admin route handler must use `adminRoute` of `@/features/access`
instead of `route`, one wrapper for each exported method:

```ts
export const POST = adminRoute(async (request) => { /* ... */ });
```

It does what `route` does, and answers 401 without a session. For every method
except `GET`, `HEAD` and `OPTIONS`, it then answers 403 unless the host and
port of `Origin` are those of the request: `X-Forwarded-Host`, or `Host` without
it ([ADR 0017](docs/adr/0017-admin-route-protection.md)). Every response gets
`Cache-Control: no-store`.

## Bot check

The first message of a conversation must pass a Cloudflare Turnstile check, which
the server verifies with Cloudflare
([ADR 0024](docs/adr/0024-turnstile-bot-check.md)). It needs two more variables.
**An `.env.local` from before them needs `TURNSTILE_SITE_KEY` and
`TURNSTILE_SECRET_KEY`, or the server answers every request with 500.**
`npm run build` and the `ingest`, `search` and `ai:check` commands need neither,
and no value turns the check off.

| Variable | Value |
|---|---|
| `TURNSTILE_SITE_KEY` | The site key of the widget. It is public and differs per environment ([ADR 0025](docs/adr/0025-turnstile-widget-in-the-browser.md)) |
| `TURNSTILE_SECRET_KEY` | The secret key of the widget |

For local work, use Cloudflare's public test keys that always pass:

```bash
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

A test key works only with a test key, and a real one only with a real one. The
test secret accepts only the dummy token `XXXX.DUMMY.TOKEN.XXXX`. Until the chat
page has the widget, send it yourself as `turnstileToken` with the first
message:

```bash
curl -N http://localhost:3000/api/messages \
  -H "content-type: application/json" \
  -d '{"question":"Can I return shoes?","turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}'
```

A follow-up, with a `conversationId`, needs no token. The call to Cloudflare
needs a network connection, also with the test secret. The server logs a warning
when a test secret is in use: with one, the check stops no bot.

## Documents page

`/admin/documents` uploads, lists and deletes help documents. The list is newest
first, each document with its status (processing, ready or failed), page count
and upload date. A failed document shows why. The "Log out" button ends the
session.

To upload, choose one PDF in "PDF file" and press "Upload". The limits are 10 MB
and 200 pages, and the PDF must have text and no password. Only one document is
processed at a time. The page checks the size before it sends the file; the
server checks everything again, and the page shows why a file was refused.

Each import counts toward the monthly cost cap, `MONTHLY_COST_CAP_USD`. When the
cap is reached, an upload fails until the next UTC month, or until the cap is
raised.

The document is processed while the upload request runs, and the list is
refreshed every 3 seconds. If the connection is lost, the list shows what really
happened: an upload that reached the server is still processed. When the session
has ended, the page offers a link to sign in again.

To delete a document, press its "Delete" button and confirm. It is no longer
used in new answers, and past conversations keep the excerpts they quoted. A
delete cannot be undone. A processing document has no button: one that is stuck
becomes failed after 10 minutes, and can then be deleted.

## Documents from the command line

Both commands need the database of the section above, with its migrations, and
use the AI provider of `.env.local`. Variables that are already set win over the
file.

```bash
npm run ingest -- ./fixtures/refund-policy.pdf
npm run search -- "Can I get my money back after two weeks?"
```

- `ingest` imports one PDF, named after its file, and prints its id, name, status
  and page count. Importing the same file again adds a second document. It counts
  toward the monthly cost cap, and at the cap fails with `DEMO_PAUSED`. `search`
  is not counted.
- `search` takes one question, in quotes, and prints the document name, page and
  similarity of each result, never its text.
- Both exit with a non-zero code on a failure, and print the reason or the error
  code. Log lines, in JSON, come before the result.

The demo documents are the four PDFs of `fixtures/`. With `AI_PROVIDER=fake` all
of them import without a key, but the search matches shared words only. Search by
meaning needs `AI_PROVIDER=openai` and a key.

**After changing `AI_PROVIDER`, import the documents again into an empty
database**, because vectors of the two providers are not comparable. For the local
database, `docker compose down -v` deletes all its data; then run
`npm run db:up`, `npm run db:migrate` and the imports.

## Old conversations

A conversation is kept for 90 days from its first question, and the chat page
says so ([ADR 0028](docs/adr/0028-deleting-old-conversations.md)).

```bash
npm run conversations:delete-old
```

**It deletes, for good, from the database that `DATABASE_URL` names**, that of
`.env.local` unless the variable is already set. It removes every conversation
older than 90 days, with its messages and source copies, and keeps the recorded
usage, so the monthly cost cap does not change. It needs no other variable and
takes no argument. It logs one line, `Old conversations deleted`, with the number
deleted, also when it is 0. A failure prints the name and code of the error and
exits with a non-zero code.

The [container image](#container-image) has no `tsx` and no sources. Its build
bundles the command into one file, `commands/delete-old-conversations.js`, which
needs `DATABASE_URL` only:

```bash
docker run --rm --network suppot_default --env DATABASE_URL=postgres://suppot:suppot@db:5432/suppot suppot node commands/delete-old-conversations.js
```

Nothing runs it on its own yet. The daily job in production and its alert are
work of specs 14 and 15, and must exist before real customers use the chat.

## Evaluation

`npm run eval` asks the 20 questions of `scripts/evaluation/questions.json`
through the production code, and prints the outcome of each and a summary, never
the text of a question, an answer or a document
([ADR 0026](docs/adr/0026-running-the-evaluation-through-the-chat-feature.md)).
**Each run pays for its calls**, unless `AI_PROVIDER` is `fake`, so it runs only
on demand. It is not part of the tests or of CI. Each run saves a JSON and a
Markdown report in `docs/eval/`. [docs/eval/README.md](docs/eval/README.md) has
the steps of a run, the manual review and the options.

It starts only when:

- the host of `DATABASE_URL` is `localhost`, `127.0.0.1` or `::1`, and the URL
  has no `host` parameter;
- the database holds the four demo documents and no other, each once and ready.

It does not check which provider the documents were imported with. Import them
with the same `AI_PROVIDER` first, or the results mean nothing.

Its questions count toward the monthly cost cap of that database, with no bot
check and no daily limit. At the cap the run stops as incomplete. It exits with
a non-zero code unless every question was answered or refused.

## Production build

The build is a standalone server (`output: "standalone"`), which the production
image and the end-to-end tests run. To run it locally, with the database and the
variables of the sections above:

```bash
npm run build
npm run standalone:assemble
npm start
```

- `standalone:assemble` copies `.next/static` and `public/` into
  `.next/standalone`, which the build leaves out. Run it after each build.
- `npm start` reads the production env files of the project (`.env.local`,
  `.env.production` and `.env`, but not `.env.development`), and then runs
  `.next/standalone/server.js`. A variable that is already set wins. Without `npm start`, `node .next/standalone/server.js`
  does not read `.env.local`.
- The server listens on port 3000 of every interface. `PORT` and `HOSTNAME`
  change that. `server.js` takes no command-line flags, and a `HOSTNAME` that
  your shell exports also counts.
- The build copies `.env` and `.env.production`, when they exist, into
  `.next/standalone`. Do not share that folder: it can hold secrets.

## Container image

The `Dockerfile` builds the production image (spec 13): the standalone server on
`node:<version of .nvmrc>-slim`, run as the non-root user `node` on port 3000.
It also holds the command that deletes [old conversations](#old-conversations).
The build takes no argument and no variable, and the image holds no secret.

```bash
docker build -t suppot .
```

Every variable of the app is set when the container starts. To run it against the
local database, with its migrations applied, put the variables in `.env.docker`,
which Git and the build ignore:

```bash
# The database is reached by its name in compose.yaml, not on 127.0.0.1.
DATABASE_URL=postgres://suppot:suppot@db:5432/suppot
AI_PROVIDER=fake
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
# The hash as it is, without quotes and without the \$ escapes of .env.local.
ADMIN_PASSWORD_HASH=
SESSION_SECRET=
```

```bash
docker run --rm -p 3000:3000 --env-file .env.docker --network suppot_default suppot
```

`suppot_default` is the network of `compose.yaml` in a folder named `suppot`
(`docker network ls` lists it). Then open `http://localhost:3000`.

The container does not run migrations. The `docker` check of CI builds the image
and runs `node tests/image/check-image.mts <image>`, which also works locally.

### Health probes

| Probe or check | Path |
|---|---|
| Startup | `/api/health` |
| Liveness | `/api/health` |
| Readiness | `/api/health` |
| Manual and post-deploy check only | `/api/health/ready` |

Never use `/api/health/ready` as a probe: it queries the database, and constant
probes would keep Neon awake.

## Tests

- `npx vitest run` runs all tests. It needs Docker, because the integration
  tests (`*.integration.test.ts`) start their own database container.
- `npx vitest run --project unit` runs the unit tests without Docker.

### End-to-end and accessibility tests

Install the browser once, and again after an update of `@playwright/test`:

```bash
npx playwright install chromium
```

On Linux, add `--with-deps` to also install its system packages.

`npm run test:e2e` builds the app, assembles it, starts its standalone server on
`http://localhost:3100` and runs
the tests of `tests/e2e/` (`*.e2e.ts`) in Chromium. It fails when something else
already uses the port. **It needs Docker**: each run starts its own PostgreSQL
with pgvector, applies the migrations and removes it afterwards
([ADR 0019](docs/adr/0019-database-for-end-to-end-tests.md)). It never uses the
development database, or the `DATABASE_URL` of the shell or of `.env.local`.
**It needs Cloudflare to be reachable**, to check the first message of each
conversation.

It needs no key or `.env.local`: the variables of `.env.example` are emptied,
except `DATABASE_URL`, which points to that container, and the AI provider is the
fake. The admin password hash and the session secret are fake values; the tests
sign in with the password of that fake hash. The Turnstile keys are Cloudflare's
public test keys, and the tests send the dummy token.

## Branch protection

`main` is protected by a repository setting, which is not part of the code:

- A pull request is required, with 0 required approvals.
- The checks `quality`, `test`, `migrations`, `build` and `e2e` are required.
- Branches must be up to date before merging.
- The rules also apply to administrators.
- Force pushes and deletion are blocked.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
