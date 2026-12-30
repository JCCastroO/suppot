# 0014. PDF extraction and token counting: libraries and where parsing runs

Status: Accepted

## Context

Spec 05 turns a PDF into chunks of about 500 tokens that keep their page number. The app needs to read text from a PDF and to count tokens as `text-embedding-3-small` does. Node offers neither.

The PDF is untrusted, although only the admin can upload one. The process that receives it also answers visitors, and must fit in 1 GB of memory (spec 13). The PDF.js 6.5.438 bundled in `unpdf` 3.1.1 has three traits that matter here:

- Parsing is CPU work. While a page is parsed, its thread runs nothing else, so no timer or `AbortSignal` fires there.
- Some malformed files leave an unhandled promise rejection, such as `XRefEntryException`, even though the call itself fails cleanly. Under plain Node this ends the process. It happened with 4 of 300 random mutations of a 2-page PDF. Next.js keeps running, but its listener would log the message.
- Some damage does not make a call fail. The text is lost with only a console warning, or with no signal at all.

## Decision

**Libraries.** Both are runtime dependencies at an exact version, and only `src/features/knowledge` uses them.

| Library | Version | Use |
|---|---|---|
| `unpdf` | 3.1.1 | Reads the text of each page, with its position. A build of PDF.js for servers |
| `gpt-tokenizer` | 4.1.2 | Counts tokens with `cl100k_base`. Only that encoding is imported |

Each library is imported by one file of the feature, which exposes a function in the feature's own types. If the bundler cannot handle one of them, it is added to `serverExternalPackages`.

**Parsing runs in a worker thread** (`node:worker_threads`), one per document. The size and signature are checked before it starts. It opens the PDF, reads the pages one by one and groups their lines. It ends with the document, whatever the outcome, and the caller gets its result only after the thread has exited. There is no pool: ADR 0003 allows one document at a time.

**Limits.** The worker stops as soon as the document has more than 200 pages or the extracted text passes 2,000,000 characters. A dense document of 200 pages has well under half of that. Its JavaScript heap is limited to 256 MB with `resourceLimits.maxOldGenerationSizeMb`, which leaves most of the 1 GB to the app. Both the text limit and the demo PDFs must fit in it; if they do not, change the value here.

**Deadline.** When the import's `AbortSignal` fires, the main thread terminates the worker, also in the middle of a page, and returns `PROCESSING_TIMEOUT`.

**What crosses the boundary.** The worker receives a copy of the bytes, so the caller's stay untouched. It returns the pages, or a failure made of a code and the kind of exception or warning. Messages never cross, because they can quote the document. The worker does not log. The main thread logs the kind.

**Failures.** The worker decides whose fault a failure is, because the class of an exception does not survive the boundary.

| What happens | Result |
|---|---|
| The library throws, or leaves an unhandled rejection | `NOT_A_PDF`, or `PDF_ENCRYPTED` when a password is needed |
| The library warns about an invalid stream, an unsupported filter or a missing font | `NOT_A_PDF` |
| The worker passes its heap limit | `DOCUMENT_TOO_LARGE` |
| Our own code throws, the worker cannot load, or it exits without a result | An exception in the caller, with the kind only. Never blamed on the document |

Our code awaits every promise, so an unhandled rejection in the worker is attributed to the library. The first outcome counts, except that a success is sent only after pending rejections had a turn to surface.

**Warnings** are captured inside the worker and never printed. They are recognised by the start of the message, since the rest can quote the document. A missing font includes a font that PDF.js cannot read, because its text is dropped. All others are dropped. The parser's evaluation of generated code stays turned off.

**Loading.** The worker's entry is not bundled. The main thread starts `src/features/knowledge/server/pdf-worker.ts` by its path from the project folder, `process.cwd()`, marked with `turbopackIgnore`, and Node 24 runs it and the files it imports directly. `outputFileTracingIncludes` in `next.config.ts` copies those files and `unpdf` into the standalone output. A test keeps that list equal to what the entry imports. So these files use only types that can be erased, relative imports with their extension, no `@/` alias and no `server-only`, and `tsconfig.json` allows imports that end in `.ts`.

A real extraction worked this way in the four places the entry must load in: the `output: "standalone"` server, run from a copy outside the repository, the Turbopack dev server, `tsx --conditions=react-server`, and Vitest.

The form that the Next.js documentation says Turbopack bundles, `new Worker(new URL("./pdf-worker.ts", import.meta.url))`, was tried first. With `Worker` from `node:worker_threads`, the build copied the entry as a static asset without the files it imports, and the standalone server failed to start the worker.

## Alternatives considered

- **Parsing in the app's process.** The simplest, with no entry file to load. Rejected because a malformed PDF can end the process, or have its message logged, through a rejection that our code cannot catch. A process-wide listener would also hide the rejections of the rest of the app. In addition, one slow page would block visitors past the deadline.
- **A child process.** Also contains a crash that takes down the whole process, but costs more memory and has the same loading problem.
- **A pool, or one long-lived worker.** Saves the start of a thread, which is small next to an import, but keeps memory and any damage from one document to the next.
- **Ignoring the parser's warnings.** Accepts more files, but stores documents with missing text as if they were complete.
- **`pdfjs-dist` directly.** The same engine, but its worker file and optional canvas package need extra care in the bundle and in the container image.
- **A command-line tool such as `pdftotext`.** Runs in its own process, but adds a system package to the image and to every development machine.
- **An online extraction service.** Better with tables and scans, but adds cost, a secret and a third party that sees the documents.
- **Estimate four characters per token.** No dependency, but wrong for tables and for other languages, and spec 09 needs the count to reserve cost.
- **`tiktoken`.** The same counts, but ships a WebAssembly file that the bundle has to include.

## Consequences

- A malformed or slow PDF fails its own import, and the app keeps answering. The worker still shares the container's CPU, so answers can be slower during an import.
- Known limit: damage that PDF.js does not signal can return an empty or partial page. Examples are truncated or corrupted compressed data, garbage LZW data and an image filter on a content stream.
- Detection depends on the wording of the library's warnings. Tests with one damaged PDF per kind of warning must pass before `unpdf` is updated.
- A warning does not say whether text was lost, so a readable PDF with, for example, a damaged image can be refused.
- The heap limit does not count binary buffers, which is where PDF.js keeps decompressed data. A small file that expands to a huge one can still exhaust the container's memory, which restarts it. The document then expires after 10 minutes (ADR 0003). This is a known risk. Only the admin can upload.
- The app must run from the project folder, or from the standalone folder, whose server changes to it. A container image must keep the copied `src/` files.
- A thread is not a security sandbox. It contains failures, not hostile code.
- A bug of ours inside the worker reaches the log without its message or stack.
- Mocks and spies of Vitest do not reach into the worker. The reading code is tested directly, and the boundary with real workers.
- Paragraphs come from the positions of the lines, so unusual layouts can be split wrongly. This affects where a chunk ends, never its page number.
- An update of `unpdf` can change the extracted text. The tests on the demo PDFs show it, and documents already imported keep their old text.
