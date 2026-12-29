# 0008. Drizzle over Prisma

Status: Accepted

## Context

The app stores documents, chunks with embeddings, conversations and usage counters in PostgreSQL with pgvector (spec 02). Search orders chunks by cosine distance, and the limits need atomic upserts. It runs in a small container that scales to zero.

## Decision

Database access uses Drizzle (`drizzle-orm`), with `drizzle-kit` for migrations. This records the choice only; both are installed with the database (spec 02).

## Alternatives considered

- **Prisma.** Mature tooling and a readable schema file, but `vector` is not a supported column type, so vector columns and similarity queries need raw SQL, and it adds a code generation step.
- **`pg` with hand-written SQL.** No ORM, but row types and migrations are maintained by hand.

## Consequences

- The schema and the queries are TypeScript, close to SQL.
- Drizzle's query errors carry the SQL and its parameters in the message. The logger replaces every error it is given, at any depth, with its name, code and stack frames, so neither is written. A message that code copies out of an error into a string is not protected.
