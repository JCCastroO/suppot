import { describe, expect, it } from "vitest";

import { readUpload } from "./read-upload";

const tenMegabytes = 10_485_760;
const bodyLimit = tenMegabytes + 64 * 1024;
const boundary = "XX";
const multipart = `multipart/form-data; boundary=${boundary}`;

const open = () => new AbortController().signal;

function request(
  body: BodyInit | null,
  headers: Record<string, string> = {},
): Request {
  return new Request("http://localhost/api/documents", {
    method: "POST",
    body,
    headers,
    // Required by Node for a stream.
    duplex: "half",
  } as RequestInit);
}

function formRequest(...fields: [string, string | File][]): Request {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);

  return request(form);
}

const pdfFile = (content = "%PDF-1.7", name = "manual.pdf") =>
  new File([content], name, { type: "application/pdf" });

const part = (filename: string, content: string) =>
  `--${boundary}\r\n` +
  `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
  `Content-Type: application/octet-stream\r\n\r\n` +
  `${content}\r\n`;

/**
 * A body that gives `chunks` and then, unless it `ends`, never says more. It
 * records how much was pulled and whether it was cancelled.
 */
function streamOf(
  chunks: Uint8Array[],
  { ends = true }: { ends?: boolean } = {},
) {
  const seen = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[seen.pulls];
        seen.pulls += 1;
        if (chunk) controller.enqueue(chunk);
        else if (ends) controller.close();
        else return new Promise<never>(() => {});
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    // Nothing is pulled before it is asked for.
    { highWaterMark: 0 },
  );

  return { stream, seen };
}

const codeOf = async (upload: Request, signal = open()) => {
  const result = await readUpload(upload, signal);
  return result.ok ? "ok" : result.error.code;
};

describe("the file of an upload", () => {
  it("is returned with its name and bytes", async () => {
    const result = await readUpload(
      formRequest(["file", pdfFile("%PDF-1.7 text", "Guide é.pdf")]),
      open(),
    );

    expect(result).toEqual({
      ok: true,
      value: {
        name: "Guide é.pdf",
        bytes: new Uint8Array(Buffer.from("%PDF-1.7 text")),
      },
    });
  });

  it("is read from a body that arrives in pieces", async () => {
    const body = Buffer.from(`${part("a.pdf", "%PDF-")}--${boundary}--\r\n`);
    const { stream } = streamOf([body.subarray(0, 10), body.subarray(10)]);

    const result = await readUpload(
      request(stream, { "content-type": multipart }),
      open(),
    );

    expect(result).toEqual({
      ok: true,
      value: { name: "a.pdf", bytes: new Uint8Array(Buffer.from("%PDF-")) },
    });
  });

  it("can be 10 MB large", async () => {
    const file = new File([new Uint8Array(tenMegabytes)], "large.pdf");

    const result = await readUpload(formRequest(["file", file]), open());

    expect(result.ok && result.value.bytes.byteLength).toBe(tenMegabytes);
  });

  it.each([
    ["has no name", part("", "%PDF-")],
    ["has no bytes", part("empty.pdf", "")],
  ])("is left to the file checks when it only %s", async (_, body) => {
    const upload = request(`${body}--${boundary}--\r\n`, {
      "content-type": multipart,
    });

    expect(await codeOf(upload)).toBe("ok");
  });
});

describe("INVALID_INPUT", () => {
  const raw = (body: string, type = multipart) =>
    request(body, { "content-type": type });

  it.each<[string, () => Request]>([
    ["no file field", () => formRequest(["other", pdfFile()])],
    ["a text value", () => formRequest(["file", "manual.pdf"])],
    ["two files", () => formRequest(["file", pdfFile()], ["file", pdfFile()])],
    [
      "a file and a text value",
      () => formRequest(["file", pdfFile()], ["file", "more"]),
    ],
    [
      "an empty file field",
      () => raw(`${part("", "")}--${boundary}--\r\n`),
    ],
    ["a JSON body", () => raw('{"file":"a"}', "application/json")],
    [
      "a URL-encoded body",
      () => raw("file=a", "application/x-www-form-urlencoded"),
    ],
    ["no content type", () => request(new Uint8Array([1, 2, 3]))],
    ["no body", () => request(null, { "content-type": multipart })],
    ["no boundary", () => raw("a", "multipart/form-data")],
    ["text in place of the parts", () => raw("hello")],
    ["a body without its end", () => raw(part("a.pdf", "%PDF-"))],
  ])("is returned for %s", async (_, upload) => {
    expect(await codeOf(upload())).toBe("INVALID_INPUT");
  });
});

describe("the size of the body", () => {
  it("refuses a Content-Length above the limit without reading", async () => {
    const { stream, seen } = streamOf([new Uint8Array(1)]);
    const upload = request(stream, {
      "content-type": multipart,
      "content-length": String(bodyLimit + 1),
    });

    expect(await codeOf(upload)).toBe("DOCUMENT_TOO_LARGE");
    expect(seen).toEqual({ pulls: 0, cancelled: false });
    expect(upload.bodyUsed).toBe(false);
    expect(upload.body?.locked).toBe(false);
  });

  it("reads a body whose Content-Length is the limit", async () => {
    const { stream, seen } = streamOf([new Uint8Array(1)]);
    const upload = request(stream, {
      "content-type": multipart,
      "content-length": String(bodyLimit),
    });

    expect(await codeOf(upload)).toBe("INVALID_INPUT");
    expect(seen.pulls).toBe(2);
  });

  it("stops reading once a body without a length passes the limit", async () => {
    const half = new Uint8Array(bodyLimit / 2);
    const { stream, seen } = streamOf([half, half, new Uint8Array(1), half]);
    const upload = request(stream, { "content-type": multipart });

    expect(await codeOf(upload)).toBe("DOCUMENT_TOO_LARGE");
    expect(seen).toEqual({ pulls: 3, cancelled: false });
  });

  it("accepts a body of exactly the limit for parsing", async () => {
    const { stream, seen } = streamOf([new Uint8Array(bodyLimit)]);
    const upload = request(stream, { "content-type": multipart });

    // Not multipart, which is found only after it was read to its end.
    expect(await codeOf(upload)).toBe("INVALID_INPUT");
    expect(seen.pulls).toBe(2);
  });
});

describe("a body that does not arrive", () => {
  const upload = (stream: ReadableStream) =>
    request(stream, { "content-type": multipart });

  it("gives PROCESSING_TIMEOUT when the signal fires", async () => {
    const { stream, seen } = streamOf([new Uint8Array(1)], { ends: false });
    const controller = new AbortController();

    const code = codeOf(upload(stream), controller.signal);
    // The first chunk is read, and the second read waits.
    await expect.poll(() => seen.pulls).toBe(2);
    controller.abort();

    expect(await code).toBe("PROCESSING_TIMEOUT");
    expect(seen.cancelled).toBe(false);
  });

  it("gives PROCESSING_TIMEOUT when the signal fired before", async () => {
    const { stream, seen } = streamOf([new Uint8Array(1)]);

    const code = await codeOf(upload(stream), AbortSignal.abort());

    expect(code).toBe("PROCESSING_TIMEOUT");
    expect(seen).toEqual({ pulls: 0, cancelled: false });
  });

  it("is an expected failure when it breaks off", async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(new Uint8Array(1));
        else controller.error(new Error("aborted"));
      },
    });

    expect(await codeOf(upload(stream))).toBe("INVALID_INPUT");
  });
});

describe("whether the reading stopped before the end of the body", () => {
  const upload = (stream: ReadableStream, headers = {}) =>
    request(stream, { "content-type": multipart, ...headers });
  const stoppedEarly = async (body: Request, signal = open()) =>
    (await readUpload(body, signal)).stoppedEarly ?? false;

  it("is so past the limit", async () => {
    const { stream } = streamOf([new Uint8Array(bodyLimit + 1)]);

    expect(await stoppedEarly(upload(stream))).toBe(true);
  });

  it("is so at the signal", async () => {
    const { stream } = streamOf([], { ends: false });

    expect(await stoppedEarly(upload(stream), AbortSignal.abort())).toBe(true);
  });

  it("is so for a body that breaks off", async () => {
    const stream = new ReadableStream({
      pull: (controller) => controller.error(new Error("aborted")),
    });

    expect(await stoppedEarly(upload(stream))).toBe(true);
  });

  it("is not so for a body refused untouched", async () => {
    const { stream } = streamOf([new Uint8Array(1)]);
    const headers = { "content-length": String(bodyLimit + 1) };

    expect(await stoppedEarly(upload(stream, headers))).toBe(false);
  });

  it("is not so for a body read to its end", async () => {
    const { stream } = streamOf([new Uint8Array(1)]);

    expect(await stoppedEarly(upload(stream))).toBe(false);
  });
});
