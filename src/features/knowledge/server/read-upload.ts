// Reads the file of an upload within a size limit and a signal (ADR 0018).

import { z } from "zod";

import { err, ok, type Result } from "@/shared/lib/result";

import { maxPdfBytes } from "../document-limits";
import type { IngestInput } from "./ingest-document";

// The largest file, and room for the multipart envelope around it.
const maxBodyBytes = maxPdfBytes + 64 * 1024;

export type UploadErrorCode =
  | "INVALID_INPUT"
  | "DOCUMENT_TOO_LARGE"
  | "PROCESSING_TIMEOUT";

// A form sent without a chosen file has a part with no name and no bytes.
const fileFields = z.tuple([
  z.instanceof(File).refine((file) => file.name !== "" || file.size > 0),
]);

const invalid = () => err("INVALID_INPUT", "The request has no single file.");
const tooLarge = () => err("DOCUMENT_TOO_LARGE", "The body is too large.");
const timedOut = () =>
  err("PROCESSING_TIMEOUT", "Receiving the file took too long.");

/** The next chunk, or `undefined` as soon as the signal fires. */
function readUnlessAborted(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array> | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);

  return new Promise((resolve, reject) => {
    const stop = () => resolve(undefined);
    signal.addEventListener("abort", stop);
    reader
      .read()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

// Never cancels the stream, also when it stops early: Node would close the
// socket, and the answer would be lost.
async function readBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): Promise<Result<Uint8Array<ArrayBuffer>[], UploadErrorCode>> {
  const reader = body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;

  for (;;) {
    let next;
    try {
      next = await readUnlessAborted(reader, signal);
    } catch {
      // The browser left, or the connection broke.
      return err("INVALID_INPUT", "The body broke off.");
    }
    if (!next) return timedOut();
    if (next.done) return ok(chunks);

    size += next.value.byteLength;
    if (size > maxBodyBytes) return tooLarge();
    chunks.push(next.value as Uint8Array<ArrayBuffer>);
  }
}

/**
 * `stoppedEarly` is set when the reading of the body stopped before its end, so
 * the rest of it may still be on its way. It is not set when the body was
 * refused untouched or was read to its end.
 */
export type UploadResult = Result<IngestInput, UploadErrorCode> & {
  stoppedEarly?: true;
};

/**
 * The name and the bytes of the one file in the `file` field of a
 * `multipart/form-data` body. The file itself is not checked. After a failure
 * with `stoppedEarly`, answer with `Connection: close`.
 */
export async function readUpload(
  request: Request,
  signal: AbortSignal,
): Promise<UploadResult> {
  // Refused from the header alone, with the body untouched.
  if (Number(request.headers.get("content-length")) > maxBodyBytes) {
    return tooLarge();
  }
  if (!request.body) return invalid();

  const body = await readBody(request.body, signal);
  if (!body.ok) return { ...body, stoppedEarly: true };

  // Not request.formData(), which has no size limit.
  const type = request.headers.get("content-type") ?? "";
  let form: FormData;
  try {
    form = await new Response(new Blob(body.value), {
      headers: { "content-type": type },
    }).formData();
  } catch {
    return invalid();
  }

  const fields = fileFields.safeParse(form.getAll("file"));
  if (!fields.success) return invalid();
  const [file] = fields.data;

  return ok({
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
}
