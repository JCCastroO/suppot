# 0018. How the upload route reads the file and limits its time

Status: Accepted

## Context

`POST /api/documents` receives a PDF of up to 10 MB in `multipart/form-data` (spec 07). A larger body must be refused before it is fully read when possible, and the whole request must end before the 240 seconds of Azure Container Apps. The container has 1 GiB of memory.

What Next.js 16.5.3 does matters here:

- A route handler has no body size limit. `request.formData()` reads everything into memory first.
- The handler starts when the headers arrive. The body is read from the socket only as the handler asks for it.
- With a `proxy.ts`, Next.js would buffer the body and silently cut it at 10 MB (`proxyClientMaxBodySize`). The app has none.
- `request.body` wraps Node's incoming request. Cancelling it, or leaving a `for await` over it early, ends the iterator, and Node then destroys the socket. The error response would be lost.

The import has its own deadline of 200 seconds, which starts after the body was read. A slow upload could push the total past 240.

## Decision

**Size.** The limit of the body is 10 MB plus 64 KB for the multipart envelope.

1. A `Content-Length` above the limit is refused with 413 and the body is not touched.
2. Otherwise the handler reads `request.body` chunk by chunk, counts the bytes, and stops when they pass the limit.
3. The complete bytes are parsed with the platform's own parser: `new Response(bytes, { headers })` and `.formData()`.
4. `checkPdfFile` still applies the exact limit of 10 MB to the file.

**Stopping early.** When the handler stops in the middle of a body, it never cancels the stream. It stops reading and answers with `Connection: close`.

**Time.** A signal of 230 seconds is created as the first step of the handler. It limits the reading of the body, and is passed to `ingestDocument`, which stops at that signal or at its own 200 seconds, whichever comes first. The command line passes no signal.

**Disconnects.** `request.signal` is never passed to the import. A browser that leaves after the body was sent does not stop it, so the document always ends as `ready` or `failed`. A browser that leaves during the body creates no document.

**Browser-safe rules.** The messages by error code and the 10 MB limit are in files of the knowledge feature that import only types. The HTTP status of each code stays in `src/shared/lib/errors.ts`, which is server code.

## Alternatives considered

- **`request.formData()` after checking `Content-Length`.** Less code, and enough for browsers, which always send the length. A client that sends no length could still fill the memory.
- **A streaming multipart parser such as `busboy`.** Keeps less in memory, but the import needs the complete file anyway, and it adds a library.
- **The file as the raw request body.** The simplest to limit, and what the Next.js guide suggests, but spec 07 defines `multipart/form-data`, and the name would need a header.
- **Cancelling the body.** The obvious way to stop, but it closes the connection before the answer.
- **One shorter import deadline.** Needs no second signal, but takes time away from every import because of rare slow uploads.

## Consequences

- No new library.
- The parser copies the data, so one upload of 10 MB can briefly hold several times its size. The lock of ADR 0003 is taken only after the body was read, so simultaneous uploads add up. Only the admin can upload.
- Time before the handler starts, such as a cold start, is not counted. The 10 seconds between 230 and 240 are the margin.
- A client that is still sending when the server stops may see a closed connection instead of the 413 or 504. Browsers do not reach the 413 case, because they send `Content-Length` and the page checks the size first.
- How the socket behaves depends on Node and Next.js, and mocks do not show it. A test against the built server covers both ways of passing the limit.
- Adding a `proxy.ts` that matches this route would break uploads close to 10 MB, unless its limit is raised.
