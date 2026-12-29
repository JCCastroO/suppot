# 0003. The database allows one document in processing

Status: Accepted

## Context

Only one document may be processed at a time, and a document stuck in `processing` for more than 10 minutes must become `failed`. Imports come from the web app and from the command line, which are separate processes. During a deployment two app revisions can overlap. There is no scheduler, and the app scales to zero.

## Decision

- A partial unique index allows at most one row with status `processing`. Inserting that row is the lock; a unique violation returns `PROCESSING_BUSY`.
- Recovery is lazy. `ingestDocument` and `listDocuments` first mark rows in `processing` for more than 10 minutes as `failed` with `PROCESSING_TIMEOUT`.
- The final transaction updates the row only if it is still `processing`. Otherwise it rolls back and saves no chunks, so a late worker cannot revive an expired or deleted document.
- Ingestion has its own deadline, shorter than the 240-second request limit, so a live import cannot reach 10 minutes.

## Alternatives considered

- **In-memory flag.** Misses the command line and overlapping revisions.
- **Session advisory lock.** Unreliable through the pooled Neon connection, where a session is not tied to one client.
- **Startup check or timer.** Startup may not happen for a long time, and a timer stops when the app scales to zero.

## Consequences

- No new service or background job.
- After a crash, uploads are refused for up to 10 minutes.
- Listing documents can perform a small, repeatable write.
