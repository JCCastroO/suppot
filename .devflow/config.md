# devflow config

## Project

- Name: suppot
- Description: AI support assistant. A company uploads its help docs (PDF), and customers get answers that cite the document, page and excerpt used.
- Default branch: main

## Task manager

- Tool: github-issues
- Location: JCCastroO/suppot + project 8
- Status mapping:
  - Backlog: Backlog
  - Ready: Ready
  - In Progress: In Progress
  - In Review: In Review
  - Done: Done
- Task text language: English

## Product

- Users / audience: end customers who ask questions; managers/admins of the company who upload and manage the help docs
- Max task size: one PR, under one day of work
- Extra definition of done: typecheck, lint, tests and build pass; migrations are included when the schema changes
- Out of scope: multi-tenancy, payments, sign-up, voice, fine-tuning

## Stack

- Language: TypeScript 5
- Frameworks: Next.js 16.5.3, React 19.3.1, Tailwind CSS 4.3.3, OpenAI API (embeddings and answer generation), Drizzle, Zod
- Data / messaging: PostgreSQL with pgvector
- Hosting: Docker image on Azure Container Apps, Neon (PostgreSQL), Cloudflare (DNS)
- Test framework: Vitest
- Build: `npm run build`
- Test: `npx vitest run`
- Typecheck: `npm run typecheck`
- Lint/format: `npm run lint`

## Architecture

- Style: Vertical Slice
- Layout: src/app/ does routing only and calls features; src/features/{name}/ holds one slice each (UI, server logic, data access) and exposes its public API in index.ts; src/shared/ holds the db client and schema, the OpenAI adapter and common UI
- Dependency rule: app -> features -> shared. A feature may import another feature only through its index.ts, with no cycles; shared never imports features
- Patterns to use: Result type for expected failures, provider adapter (OpenAI behind a small interface), repository functions for database access, schema validation of all external input with Zod, TDD for business rules; apply SOLID and GoF patterns only to solve a problem that already exists
- Patterns to avoid: business logic in components, pages or route handlers; generic repository; abstractions with no current need; "use client" where a Server Component would work; Zustand for state management
- ADR folder: docs/adr

## Conventions

- Naming: kebab-case files, PascalCase components and types, camelCase functions and variables; follow Clean Code
- Error handling: Result type inside features, mapped to JSON errors with the right HTTP status at the route; once an answer has started streaming, send errors as a stream event; never show internal details to users
- Logging / observability: structured JSON logs with a request id; never log document text, customer questions or secrets
- API style: REST-style route handlers under /api with plural kebab-case names; Server Actions for the app's own forms, except PDF upload, which uses a route handler
- Testing: mock OpenAI in unit tests; test vector search against a real pgvector database; measure answer quality with a separate 20-question eval script, outside Vitest
- Security: treat PDF text and customer questions as untrusted data, never as instructions; check the admin session on every admin route and action; enforce the visitor rate limit and the monthly cost cap on the server

## Agent notes

### product-owner

- Reject or question any task that falls under "Out of scope".

### architect

- Record an ADR before a new library or service is added.

### developer

- Read the relevant guide in node_modules/next/dist/docs/ before writing Next.js code (see AGENTS.md).

### qa-reviewer

- Check that every answer has at least one source or is an explicit "I don't know".
- Check that no feature imports another feature's internal files.
