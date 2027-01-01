# Suppot specs: overview

Suppot (support + bot) answers customer questions from a company's PDF help docs and cites the document, page and excerpt it used. When the docs do not cover a question, it says so.

## How to use these specs

- Build the stages in order. Each stage lists its dependencies and splits into PRs of less than one day.
- **Must** is required for acceptance. **Should** is recommended and can become a follow-up issue.
- A stage is done when its acceptance criteria pass and the definition of done below is met.

## Stages

| # | Spec | Depends on | Result |
|---|---|---|---|
| 01 | Project setup and architecture | none | App runs; folder rules enforced by lint |
| 02 | Database and migrations | 01 | Six tables on PostgreSQL + pgvector |
| 03 | CI workflow | 01, 02 | Every PR is checked |
| 04 | OpenAI adapter | 01 | Embeddings and streamed answers behind an interface |
| 05 | Knowledge ingestion | 02, 04 | A PDF becomes searchable chunks |
| 06 | Admin access | 01 | Protected admin area |
| 07 | Documents admin | 05, 06 | Upload, list and delete documents |
| 08 | Chat answering | 05 | Streamed answers with sources or "I don't know" |
| 09 | Usage limits | 02, 08 | Visitor limit and monthly cost cap |
| 10 | Chat interface | 08, 09 | Public chat page |
| 11 | Answer quality evaluation | 08 | Measured retrieval and refusal quality |
| 12 | Conversations and unanswered questions | 06, 08 | Admin insight pages |
| 13 | Production container | 01 | Small, non-root Docker image |
| 14 | Terraform infrastructure | 13 | Azure Container Apps, Neon Free, DNS |
| 15 | Deploy workflow | 03, 14 | Merge to main deploys safely |

CI comes third, not last, so that every feature PR is checked from the start.

## Fixed decisions

| Topic | Decision |
|---|---|
| Architecture | Vertical Slice: `app -> features -> shared` |
| Cross-feature imports | Only through the other feature's `index.ts`, with no cycles |
| Source display | Excerpt, document name and page. The original PDF is not stored |
| Vector search | Exact cosine search, no ANN index. Reconsider above about 10,000 chunks |
| Embeddings | `text-embedding-3-small`, 1536 dimensions |
| Answers | `gpt-6-luna`, set through configuration |
| Hosting | Azure Container Apps, Neon Free, Cloudflare DNS, GitHub Container Registry |

## Versions checked together

Installed and tested together on 29 December 2026 with Node.js 22: lint rules, type check, unit test runner, standalone build, migration generation, and a vector query.

| Package | Version | Package | Version |
|---|---|---|---|
| next | 16.5.3 | openai | 7.82.1 |
| react | 19.3.1 | iron-session | 9.1.1 |
| tailwindcss | 4.3.3 | @node-rs/argon2 | 2.2.2 |
| typescript | 5.x | unpdf | 3.1.1 |
| drizzle-orm | 0.45.4 | gpt-tokenizer | 4.1.2 |
| drizzle-kit | 0.31.11 | pino | 10.4.0 |
| pg | 8.23.1 | vitest | 5.1.2 |
| zod | 4.6.7 | eslint-plugin-boundaries | 7.4.5 |

Keep TypeScript on 5.x: `eslint-config-next` 16.5.3 does not accept TypeScript 7.

## Environment variables

| Name | Secret | Introduced in | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | 02 | Runtime connection (pooled on Neon) |
| `DATABASE_URL_DIRECT` | yes | 02 | Migrations only (direct on Neon) |
| `AI_PROVIDER` | no | 04 | `openai` (default) or `fake`, which needs no key. Do not set it in the deployment |
| `OPENAI_API_KEY` | yes | 04 | OpenAI access. Required when `AI_PROVIDER` is `openai` |
| `OPENAI_ANSWER_MODEL` | no | 04 | Default `gpt-6-luna`. Must be in the price table |
| `OPENAI_REASONING_EFFORT` | no | 04 | Default `none`. Also `low`, `medium`, `high` |
| `OPENAI_EMBEDDING_MODEL` | no | 04 | Default `text-embedding-3-small`. Must be in the price table |
| `ADMIN_PASSWORD_HASH` | yes | 06 | Argon2id hash |
| `SESSION_SECRET` | yes | 06 | At least 32 random characters |
| `RETRIEVAL_MIN_SIMILARITY` | no | 08 | Default 0.3 ([ADR 0027](../adr/0027-similarity-threshold.md)) |
| `RETRIEVAL_TOP_K` | no | 05 | Default 5 |
| `VISITOR_DAILY_LIMIT` | no | 09 | Default 20 |
| `IP_DAILY_LIMIT` | no | 09 | Default 60 |
| `MONTHLY_COST_CAP_USD` | no | 09 | Default 3 |
| `TURNSTILE_SITE_KEY` | no | 10 | Bot check, browser side |
| `TURNSTILE_SECRET_KEY` | yes | 09 | Bot check, server side |

## Definition of done

- Type check, lint, tests and build pass in CI.
- Migrations are included when the schema changes.
- New environment variables are in `.env.example` and in the table above.
- A new library or service has an ADR.
- No document text, customer question or secret appears in logs.

## Out of scope

Multi-tenancy, payments, sign-up, voice, fine-tuning, OCR for scanned PDFs, dark theme.
