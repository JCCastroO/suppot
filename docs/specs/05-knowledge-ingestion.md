# Stage 05: Knowledge ingestion

## Goal

Turn a PDF into chunks that can be searched by meaning and cited by page.

**Depends on:** 02, 04

## Scope

**In:** text extraction, cleaning, chunking, embedding, storage, search, command-line import.

**Out:** upload UI, answer generation, OCR.

## Requirements

1. Text must be extracted page by page. Page numbers start at 1.
2. A chunk must never span two pages, so that every citation is exact.
3. Chunks should follow paragraphs, target about 500 tokens, and overlap by 50 to 80 tokens within the same page.
4. The next page's first paragraph must not be merged silently. Continuation is handled at search time (requirement 9).
5. Repeated headers and footers should be removed.
6. Statuses must move from `processing` to `ready` or `failed`.
7. Chunks and the `ready` status must be saved in one transaction. A failed document has no chunks.
8. Embedding calls must happen outside the database transaction.
9. When the best match is the last chunk of a page, search should also return the first chunk of the next page, with its own page number.
10. Search must only use `ready` documents.
11. A document stuck in `processing` for more than 10 minutes must be marked `failed`.

## Install

```bash
npm i unpdf gpt-tokenizer
```

## Limits

| Rule | Value | Error code |
|---|---|---|
| File size | 10 MB | `DOCUMENT_TOO_LARGE` |
| Memory needed to read the file | 256 MB of JavaScript heap | `DOCUMENT_TOO_LARGE` |
| Pages | 200 | `TOO_MANY_PAGES` |
| Real PDF signature (`%PDF-`) | required | `NOT_A_PDF` |
| A file or page that cannot be read, or damage that the parser reports: an invalid stream, an unsupported filter or a missing font | rejected | `NOT_A_PDF` |
| Time to read the text | the deadline of the import | `PROCESSING_TIMEOUT` |
| Extracted text | 2,000,000 characters | `DOCUMENT_TOO_LARGE` |
| Encrypted file that needs a password to open | rejected; restrictions alone, such as no printing, are accepted | `PDF_ENCRYPTED` |
| No extractable text | rejected | `NO_TEXT_FOUND` |

## Public API of the feature

```ts
ingestDocument(input: { name: string; bytes: Uint8Array }): Promise<Result<DocumentSummary, IngestErrorCode>>
listDocuments(): Promise<DocumentSummary[]>
deleteDocument(id: string): Promise<Result<void, "NOT_FOUND">>
searchChunks(question: string): Promise<Result<SearchOutput, AiErrorCode>>

type SearchOutput = { chunks: RetrievedChunk[]; usage: TokenUsage };
type RetrievedChunk = {
  chunkId: string; documentName: string; page: number; content: string; similarity: number;
};
```

`similarity` is `1 - cosine distance`. Order by distance ascending.

## Command-line import

`npm run ingest -- ./fixtures/refund-policy.pdf` imports a file without the admin UI. It unblocks stages 08 and 11.

## Demo documents

Create four short PDFs for the fictional store Northwind Outfitters: refunds, shipping, warranty, accounts. Include a table, a repeated footer, and one explanation that continues on the next page.

## Acceptance criteria

- [ ] Importing a demo PDF stores chunks with correct page numbers.
- [ ] "Can I get my money back after two weeks?" returns the refund page among the top 5, although the PDF says "refund".
- [ ] A scanned PDF fails with `NO_TEXT_FOUND`.
- [ ] If embedding fails halfway, the document is `failed` and has no chunks.
- [ ] Logs show counts and durations, never text.

## Tests

- **Unit:** chunk size, overlap, page boundary, a paragraph longer than the limit, empty page.
- **Integration:** import with the fake provider, transaction rollback, search ignores documents that are not `ready`.

## Suggested PRs

1. Extraction and validation.
2. Chunking, test first.
3. Embedding, storage and status flow.
4. Search, command-line import and demo PDFs.

## Watch out for

- Tables often lose their layout when extracted. Read the extracted text before tuning anything else.
- Never build SQL by joining strings, including vectors.
- Known limit: damage that the PDF library does not signal, such as truncated compressed data, can leave a page empty or partial (ADR 0014).
