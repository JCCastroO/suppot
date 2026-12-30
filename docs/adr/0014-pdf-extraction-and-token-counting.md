# 0014. PDF extraction and token counting: libraries and where parsing runs

Status: Accepted

## Context

Spec 05 turns a PDF into chunks of about 500 tokens that keep their page number. The app needs to read text from a PDF and to count tokens as `text-embedding-3-small` does. Node offers neither.

The PDF is untrusted, although only the admin can upload one. Parsing is CPU work: while one page is parsed, the process serves nothing else, and no timer or `AbortSignal` fires. The app also answers visitors from that process, and must fit in 1 GB of memory (spec 13).

## Decision

**Libraries.** Both are runtime dependencies at an exact version, and only `src/features/knowledge` uses them.

| Library | Version | Use |
|---|---|---|
| `unpdf` | 3.1.1 | Reads the text of each page, with its position. A build of PDF.js for servers |
| `gpt-tokenizer` | 4.1.2 | Counts tokens with `cl100k_base`. Only that encoding is imported |

Each library is imported by one file of the feature, which exposes a function in the feature's own types. If the bundler cannot handle one of them, it is added to `serverExternalPackages`.

**Parsing runs in the app's process**, one page at a time. Between pages, extraction gives control back to the event loop and checks the import's deadline. It stops as soon as the document has more than 200 pages or the extracted text passes 2,000,000 characters. A dense document of 200 pages has well under half of that.

**The parser gets a copy of the bytes**, because it may take ownership of the buffer it receives. Its evaluation of generated code and its console output are turned off.

**Failures.** An exception of the parser becomes `NOT_A_PDF`, or `PDF_ENCRYPTED` when a password is needed. Only the kind of exception is logged, never its message. Exceptions of our own code are not converted.

## Alternatives considered

- **`pdfjs-dist` directly.** The same engine, but its worker file and optional canvas package need extra care in the bundle and in the container image.
- **A worker thread.** Can be stopped in the middle of a page and can have its own memory limit. It needs a separate entry file that works under Turbopack, `tsx` and Vitest. Not justified while the only person who uploads is the admin.
- **A command-line tool such as `pdftotext`.** Runs in its own process, but adds a system package to the image and to every development machine.
- **An online extraction service.** Better with tables and scans, but adds cost, a secret and a third party that sees the documents.
- **Estimate four characters per token.** No dependency, but wrong for tables and for other languages, and spec 09 needs the count to reserve cost.
- **`tiktoken`.** The same counts, but ships a WebAssembly file that the bundle has to include.

## Consequences

- One pathological page can block the process past the deadline. The admin's other requests and the visitors wait until it ends or the liveness probe restarts the container. The document then expires after 10 minutes (ADR 0003).
- Move parsing to a worker thread if uploads open to other people, or if one page of a real document blocks for more than a second.
- Paragraphs come from the positions of the lines, so unusual layouts can be split wrongly. This affects where a chunk ends, never its page number.
- An update of `unpdf` can change the extracted text. The tests on the demo PDFs show it, and documents already imported keep their old text.
