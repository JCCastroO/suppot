# Stage 07: Documents admin

## Goal

The admin can upload, follow and delete help documents without technical help.

**Depends on:** 05, 06

## Scope

**In:** documents page, upload endpoint, list, delete.

**Out:** editing, versioning, bulk upload, viewing the original PDF.

## Requirements

1. Upload must use a route handler, not a Server Action, because Server Actions limit the body to 1 MB by default.
2. The server must repeat every check from stage 05. The browser's file type is not trusted.
3. A body above the limit must be rejected before it is fully read whenever possible.
4. Processing must finish inside the upload request. Work left in the background may be stopped when Azure scales to zero.
5. Only one document may be processed at a time.
6. Failures must show a clear reason and what to do next.
7. Deletion must ask for confirmation and explain that old conversations keep their excerpts.
8. Status must use text and an icon, not only color.

## API

| Method | Path | Success |
|---|---|---|
| `GET` | `/api/documents` | 200, list |
| `POST` | `/api/documents` | 201, document; field `file` in `multipart/form-data` |
| `DELETE` | `/api/documents/{id}` | 204 |

## Messages

| Code | Text |
|---|---|
| `NOT_A_PDF` | This file isn't a PDF. Choose a PDF file. |
| `DOCUMENT_TOO_LARGE` | This file is too large. The limit is 10 MB. Try splitting it. |
| `TOO_MANY_PAGES` | The PDF has more than 200 pages. Try splitting it. |
| `PDF_ENCRYPTED` | This PDF is password-protected. Remove the password and upload it again. |
| `NO_TEXT_FOUND` | We couldn't read any text. The file may be a scan. |
| `PROCESSING_BUSY` | Another document is being processed. Try again in a moment. |
| `DEMO_PAUSED` | The monthly budget has been reached. Uploads are available again next month. |

## UI states

Empty, uploading, processing, ready, failed, deleting, connection error.

## Acceptance criteria

- [ ] A valid PDF goes from upload to `ready` and is searchable.
- [ ] Each error above appears for the matching file.
- [ ] A renamed `.txt` file is rejected.
- [ ] Reloading the page during processing still shows the right status.
- [ ] Deleting a document removes it from search immediately.
- [ ] The page works with the keyboard only.

## Tests

- Route: valid file, each rejection, signed out, cross-origin request.
- UI: error message mapping and delete confirmation.

## Suggested PRs

1. API routes and tests.
2. List, upload and states.
3. Delete with confirmation.

## Watch out for

- Azure Container Apps ends a request after 240 seconds. Measure a 200-page PDF and lower the page limit if it gets close.
- Refresh the list by polling every few seconds, only while a document is processing.

## Measured: 200 pages against the request limit

The page limit stays at 200. A synthetic manual of 200 pages (about 128,000 words, 401 chunks, 161,000 embedded tokens), made by `npm run manual:generate -- <file.pdf>`, was imported through `POST /api/documents` with the real OpenAI provider. The built server (`next start`) had 0.5 CPU and 1 GiB of memory.

| Measure, over 3 runs | Result |
|---|---|
| Reading the text | 2.0 s |
| Embedding | 4.5 to 5.7 s |
| Whole import | 7.3 to 8.5 s |
| Plus the upload of 10 MB at 5 Mbit/s (17 s) | at most 26 s, below 230 s |
| Peak memory of the container (`memory.peak`) | 254 MiB |
| Peak resident memory of the server process (`VmHWM`) | 326 MiB |

One more run, with the file padded to 10 MB, imported in 6.7 s and peaked at 278 MiB (`memory.peak`) and 352 MiB (`VmHWM`).

This was a local Docker CPU quota on an AMD Ryzen 5 5600G, with a local database. It only approximates Azure and Neon, so stages 14 and 15 repeat the upload on the public host. A PDF with embedded fonts and images can take longer to read than this one.
