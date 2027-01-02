import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { after } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { POST } from "@/app/api/documents/route";
import { login } from "@/features/access";
import { searchChunks } from "@/features/knowledge";
import { createFakeProvider, getAiProvider } from "@/shared/ai";
import { getDb } from "@/shared/db/client";
import { documents, usageDaily } from "@/shared/db/schema";
import { err } from "@/shared/lib/result";

import { fakeAdminPassword, signInAdminEnv } from "./support/admin-env";
import { buildPdf } from "./support/build-pdf";
import { createTestDatabase } from "./support/database";
import { closePool } from "./support/pool";

// POST /api/documents with its guard, on a real database (spec 07, ADR 0018).
// tests/e2e/upload-limit.e2e.ts covers what only the built server shows.

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));
vi.mock("next/cache", () => ({ io: async () => {} }));
// Outside a request, the real connection() throws.
vi.mock("next/server", () => ({ connection: vi.fn(), after: vi.fn() }));

const host = "admin.example.com";
const origin = `https://${host}`;
const url = `${origin}/api/documents`;

const tenMegabytes = 10_485_760;
const bodyLimit = tenMegabytes + 64 * 1024;
const requestLimitMs = 230_000;

const sentence = "Refunds take five days.";
const pdf = () => buildPdf([[sentence]]);

const fakeProvider = createFakeProvider();

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
  vi.stubEnv("SESSION_SECRET", signInAdminEnv.SESSION_SECRET);
  vi.stubEnv("ADMIN_PASSWORD_HASH", signInAdminEnv.ADMIN_PASSWORD_HASH);
  jar.clear();
  vi.mocked(after).mockClear();
  const result = await login(fakeAdminPassword, "203.0.113.2");
  expect(result.ok).toBe(true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await getDb().delete(documents);
  await getDb().delete(usageDaily);
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await closePool();
  await database?.drop();
});

const fileOf = (
  bytes: Uint8Array | string = pdf(),
  name = "manual.pdf",
  type = "application/pdf",
) => new File([bytes as BlobPart], name, { type });

const post = (body: BodyInit, init: RequestInit = {}) =>
  new Request(url, {
    method: "POST",
    body,
    // Required by Node for a stream.
    duplex: "half",
    ...init,
    headers: { host, origin, ...(init.headers as Record<string, string>) },
  } as RequestInit);

function formOf(file: File | string, field = "file") {
  const form = new FormData();
  form.append(field, file);
  return form;
}

const uploadRequest = (file = fileOf(), init?: RequestInit) =>
  post(formOf(file), init);

const upload = (file = fileOf()) => POST(uploadRequest(file));

const multipart = { "content-type": "multipart/form-data; boundary=XX" };

/** A body that gives `chunks` and then ends, breaks off or says nothing more. */
function streamOf(
  chunks: Uint8Array[],
  then: "end" | "break" | "wait" = "end",
) {
  const seen = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const chunk = chunks[seen.pulls];
        seen.pulls += 1;
        if (chunk) controller.enqueue(chunk);
        else if (then === "end") controller.close();
        else if (then === "break") controller.error(new Error("aborted"));
        else return new Promise<never>(() => {});
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );

  return { stream, seen };
}

/** The start of a multipart body whose file has not fully arrived. */
const partialBody = () =>
  Buffer.from(
    "--XX\r\n" +
      'Content-Disposition: form-data; name="file"; filename="a.pdf"\r\n\r\n' +
      "%PDF-1.7",
  );

/** Replaces the signal of the request's 230 seconds, to fire it by hand. */
function controlDeadline(onCreate = () => {}) {
  const controller = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    if (ms !== requestLimitMs) return timeout(ms);
    onCreate();
    return controller.signal;
  });

  return {
    spy,
    fire: () =>
      controller.abort(new DOMException("Too late", "TimeoutError")),
  };
}

/** Runs `before` while the embedding call of the import is in progress. */
function duringEmbedding(before: () => unknown) {
  return vi
    .spyOn(getAiProvider(), "embed")
    .mockImplementation(async (texts) => {
      await before();
      return fakeProvider.embed(texts);
    });
}

const rows = () => getDb().select().from(documents);

/** What after() was given, run as Next.js runs it once the response closes. */
const registered = () =>
  vi
    .mocked(after)
    .mock.calls.map(async ([task]) =>
      typeof task === "function" ? task() : task,
    );

async function expectError(
  response: Response,
  status: number,
  code: string,
  message: string,
) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    error: { code, message, requestId: expect.any(String) },
  });
}

const messages = {
  INVALID_INPUT: "Choose a PDF file to upload.",
  NOT_A_PDF: "This file isn't a PDF. Choose a PDF file.",
  DOCUMENT_TOO_LARGE:
    "This file is too large. The limit is 10 MB. Try splitting it.",
  TOO_MANY_PAGES: "The PDF has more than 200 pages. Try splitting it.",
  PDF_ENCRYPTED:
    "This PDF is password-protected. Remove the password and upload it again.",
  NO_TEXT_FOUND: "We couldn't read any text. The file may be a scan.",
  PROCESSING_BUSY:
    "Another document is being processed. Try again in a moment.",
  DOCUMENT_DELETED:
    "This document was deleted while it was processing. Upload it again if you still need it.",
  EMBEDDING_FAILED: "We couldn't process this document right now. Try again.",
  PROCESSING_TIMEOUT:
    "Processing took too long. Try again, or split the file.",
  INTERNAL_ERROR: "Something went wrong. Try again.",
  DEMO_PAUSED:
    "The monthly budget has been reached. Uploads are available again next month.",
};

type Code = keyof typeof messages;

const expectRefusal = (response: Response, status: number, code: Code) =>
  expectError(response, status, code, messages[code]);

const fileFrom = (path: string) =>
  fileOf(readFileSync(new URL(path, import.meta.url)));

/** A valid PDF of exactly this size, filled up with a comment. */
function pdfOfSize(size: number): Uint8Array {
  const padded = (length: number) =>
    buildPdf([
      {
        content: `%${"a".repeat(length)}\nBT /F1 12 Tf 72 720 Td (${sentence}) Tj ET\n`,
      },
    ]);
  const guess = size - 1000;

  return padded(guess + size - padded(guess).length);
}

describe("a valid PDF", () => {
  it("returns 201 with the ready document, and its text is found", async () => {
    const response = await upload();

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    const [row] = await rows();
    expect(body).toEqual({
      id: row.id,
      name: "manual.pdf",
      status: "ready",
      pageCount: 1,
      errorCode: null,
      createdAt: row.createdAt.toISOString(),
    });

    const found = await searchChunks(sentence);
    expect(found.ok && found.value.chunks[0]).toMatchObject({
      documentName: "manual.pdf",
      content: sentence,
    });
  });

  it("is answered only after the import ends", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const embed = duringEmbedding(() => held);
    let answered = false;

    const answer = upload().then((response) => {
      answered = true;
      return response;
    });
    await expect.poll(() => embed.mock.calls.length).toBe(1);
    // Lets an early answer arrive.
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).toBe(false);
    release();

    expect((await answer).status).toBe(201);
    expect(await rows()).toMatchObject([{ status: "ready" }]);
  });

  it("is accepted with another type and name", async () => {
    const response = await upload(fileOf(pdf(), "notes.txt", "text/plain"));

    expect(response.status).toBe(201);
    expect(await rows()).toMatchObject([{ name: "notes.txt" }]);
  });

  it("is accepted when it only restricts printing", async () => {
    const response = await upload(fileFrom("./support/pdf/restricted.pdf"));

    expect(response.status).toBe(201);
  });

  it("makes two documents when uploaded twice", async () => {
    const statuses = [(await upload()).status, (await upload()).status];

    expect(statuses).toEqual([201, 201]);
    const stored = await rows();
    expect(new Set(stored.map((row) => row.id)).size).toBe(2);
  });
});

describe("the size of the file", () => {
  it("accepts a file of exactly 10 MB", async () => {
    const bytes = pdfOfSize(tenMegabytes);
    expect(bytes.byteLength).toBe(tenMegabytes);

    const response = await upload(fileOf(bytes));

    expect(response.status).toBe(201);
  });

  it("refuses one byte more", async () => {
    const response = await upload(fileOf(pdfOfSize(tenMegabytes + 1)));

    // The whole body was read, so the connection stays.
    expect(response.headers.get("connection")).toBeNull();
    await expectRefusal(response, 413, "DOCUMENT_TOO_LARGE");
    expect(await rows()).toEqual([]);
  });
});

describe("a refused file", () => {
  it("is a text file renamed to .pdf and sent as a PDF", async () => {
    const response = await upload(fileOf("Just some text.", "notes.pdf"));

    await expectRefusal(response, 415, "NOT_A_PDF");
    expect(await rows()).toEqual([]);
  });

  it.each<[Code, string, () => File]>([
    [
      "TOO_MANY_PAGES",
      "201 pages",
      () => fileOf(buildPdf(Array.from({ length: 201 }, () => ["text"]))),
    ],
    [
      "PDF_ENCRYPTED",
      "a password",
      () => fileFrom("./support/pdf/password-protected.pdf"),
    ],
    ["NO_TEXT_FOUND", "no text", () => fileOf(buildPdf([[]]))],
  ])("gets 422 %s for %s", async (code, _, file) => {
    await expectRefusal(await upload(file()), 422, code);

    expect(await rows()).toMatchObject([{ status: "failed", errorCode: code }]);
  });
});

describe("a body without one file", () => {
  it.each<[string, () => Request]>([
    ["no file field", () => post(formOf(fileOf(), "other"))],
    ["a text value", () => post(formOf("manual.pdf"))],
    [
      "a JSON body",
      () => post("{}", { headers: { "content-type": "application/json" } }),
    ],
  ])("gets 400 and creates no document: %s", async (_, request) => {
    const response = await POST(request());

    expect(response.headers.get("connection")).toBeNull();
    await expectRefusal(response, 400, "INVALID_INPUT");
    expect(await rows()).toEqual([]);
  });
});

describe("a body that is too large", () => {
  it("is refused from its Content-Length, without being touched", async () => {
    const { stream, seen } = streamOf([new Uint8Array(1)]);
    const request = post(stream, {
      headers: { ...multipart, "content-length": String(bodyLimit + 1) },
    });

    const response = await POST(request);

    expect(response.headers.get("connection")).toBeNull();
    await expectRefusal(response, 413, "DOCUMENT_TOO_LARGE");
    expect(seen).toEqual({ pulls: 0, cancelled: false });
    expect(await rows()).toEqual([]);
  });

  it("is left unread past the limit, and the connection closes", async () => {
    const half = new Uint8Array(bodyLimit / 2);
    const { stream, seen } = streamOf([half, half, new Uint8Array(1), half]);

    const response = await POST(post(stream, { headers: multipart }));

    expect(response.headers.get("connection")).toBe("close");
    await expectRefusal(response, 413, "DOCUMENT_TOO_LARGE");
    expect(seen).toEqual({ pulls: 3, cancelled: false });
    expect(await rows()).toEqual([]);
  });
});

describe("the signal of 230 seconds", () => {
  it("is created before the body is touched", async () => {
    const { stream, seen } = streamOf([partialBody()]);
    const request = post(stream, { headers: multipart });
    let atCreation: unknown;
    const { spy } = controlDeadline(() => {
      atCreation = { pulls: seen.pulls, locked: request.body?.locked };
    });

    await POST(request);

    expect(spy).toHaveBeenCalledWith(requestLimitMs);
    expect(atCreation).toEqual({ pulls: 0, locked: false });
  });

  it("stops a body that is not complete, without a document", async () => {
    const deadline = controlDeadline();
    const { stream, seen } = streamOf([partialBody()], "wait");

    const answer = POST(post(stream, { headers: multipart }));
    await expect.poll(() => seen.pulls).toBe(2);
    deadline.fire();
    const response = await answer;

    expect(response.headers.get("connection")).toBe("close");
    await expectRefusal(response, 504, "PROCESSING_TIMEOUT");
    expect(seen.cancelled).toBe(false);
    expect(await rows()).toEqual([]);
  });

  it("also stops the import", async () => {
    const deadline = controlDeadline();
    duringEmbedding(deadline.fire);

    const response = await upload();

    expect(response.headers.get("connection")).toBeNull();
    await expectRefusal(response, 504, "PROCESSING_TIMEOUT");
    expect(await rows()).toMatchObject([
      { status: "failed", errorCode: "PROCESSING_TIMEOUT" },
    ]);
  });
});

describe("a browser that leaves", () => {
  it("during the body creates no document", async () => {
    const { stream } = streamOf([partialBody()], "break");

    const response = await POST(post(stream, { headers: multipart }));

    expect(response.headers.get("connection")).toBe("close");
    await expectRefusal(response, 400, "INVALID_INPUT");
    expect(await rows()).toEqual([]);
  });

  it("after the body does not stop the import", async () => {
    const browser = new AbortController();
    const request = uploadRequest(fileOf(), { signal: browser.signal });
    let bodyUsed: boolean | undefined;
    duringEmbedding(() => {
      bodyUsed = request.bodyUsed;
      browser.abort();
    });

    const response = await POST(request);

    expect(bodyUsed).toBe(true);
    expect(request.signal.aborted).toBe(true);
    expect(response.status).toBe(201);
    expect(await rows()).toMatchObject([{ status: "ready" }]);
  });
});

describe("a failure during the import", () => {
  it("returns PROCESSING_BUSY and adds no row while one is processing", async () => {
    await getDb()
      .insert(documents)
      .values({ name: "other.pdf", status: "processing" });

    await expectRefusal(await upload(), 409, "PROCESSING_BUSY");

    expect(await rows()).toMatchObject([{ name: "other.pdf" }]);
  });

  it("returns DOCUMENT_DELETED when the document is deleted", async () => {
    duringEmbedding(async () => {
      const [{ id }] = await rows();
      await getDb().delete(documents).where(eq(documents.id, id));
    });

    await expectRefusal(await upload(), 409, "DOCUMENT_DELETED");

    expect(await rows()).toEqual([]);
  });

  it("returns 503 DEMO_PAUSED at the monthly cap", async () => {
    await getDb()
      .insert(usageDaily)
      .values({
        date: new Date().toISOString().slice(0, 10),
        subject: "global",
        costMicros: 3_000_000,
      });
    const embed = vi.spyOn(getAiProvider(), "embed");

    await expectRefusal(await upload(), 503, "DEMO_PAUSED");

    expect(embed).not.toHaveBeenCalled();
    expect(await rows()).toMatchObject([
      { status: "failed", errorCode: "DEMO_PAUSED" },
    ]);
  });

  it("returns EMBEDDING_FAILED when the provider fails", async () => {
    vi.spyOn(getAiProvider(), "embed").mockResolvedValue(
      err("UNAVAILABLE", "Down."),
    );

    await expectRefusal(await upload(), 502, "EMBEDDING_FAILED");

    expect(await rows()).toMatchObject([
      { status: "failed", errorCode: "EMBEDDING_FAILED" },
    ]);
  });

  it("returns 500 for an exception, and marks the document failed", async () => {
    vi.spyOn(getAiProvider(), "embed").mockRejectedValue(
      new Error("An internal detail"),
    );

    await expectRefusal(await upload(), 500, "INTERNAL_ERROR");

    expect(await rows()).toMatchObject([
      { status: "failed", errorCode: "INTERNAL_ERROR" },
    ]);
  });
});

// A shutdown waits for what after() was given (ADR 0029).
describe("the registration with after()", () => {
  it("is made while the import runs, and settles when it has ended", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const embed = duringEmbedding(() => held);
    const answer = upload();
    await expect.poll(() => embed.mock.calls.length).toBe(1);

    expect(after).toHaveBeenCalledOnce();
    let settled = false;
    const [ending] = registered();
    void ending.then(() => (settled = true));
    // Lets an early settlement arrive.
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    release();

    await ending;
    expect(await rows()).toMatchObject([{ status: "ready" }]);
    expect((await answer).status).toBe(201);
  });

  it("does not reject for a failing import, which the handler sees", async () => {
    vi.spyOn(getAiProvider(), "embed").mockRejectedValue(
      new Error("An internal detail"),
    );

    await expectRefusal(await upload(), 500, "INTERNAL_ERROR");

    expect(after).toHaveBeenCalledOnce();
    await expect(registered()[0]).resolves.toBeUndefined();
  });

  it.each<[string, number, () => Request]>([
    ["a body without a file", 400, () => post(formOf(fileOf(), "other"))],
    [
      "a body that is too large",
      413,
      () =>
        post(streamOf([]).stream, {
          headers: {
            ...multipart,
            "content-length": String(bodyLimit + 1),
          },
        }),
    ],
    [
      "a browser that leaves during the body",
      400,
      () =>
        post(streamOf([partialBody()], "break").stream, {
          headers: multipart,
        }),
    ],
  ])("is not made for %s", async (_, status, request) => {
    const response = await POST(request());

    expect(response.status).toBe(status);
    expect(after).not.toHaveBeenCalled();
  });
});

describe("the guard", () => {
  it.each<[string, number, string, () => void, string]>([
    ["signed out", 401, "UNAUTHORIZED", () => jar.clear(), origin],
    ["another origin", 403, "FORBIDDEN", () => {}, "https://evil.example"],
  ])("refuses %s with %i, without a document", async (...row) => {
    const [, status, code, arrange, from] = row;
    arrange();
    const request = uploadRequest(fileOf(), { headers: { origin: from } });

    const response = await POST(request);

    expect(response.status).toBe(status);
    expect(response.headers.get("connection")).toBeNull();
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(request.bodyUsed).toBe(false);
    expect(await rows()).toEqual([]);
  });
});

describe("the logs", () => {
  it("hold no text, content or name of a file", async () => {
    let output = "";
    const capture = (chunk: unknown) => {
      output += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    const name = "private-name.pdf";

    await upload(fileOf(pdf(), name));
    await upload(fileOf("private content", name));
    await POST(post(formOf(fileOf(pdf(), name), "other")));
    vi.spyOn(getAiProvider(), "embed").mockRejectedValue(new Error(sentence));
    await upload(fileOf(pdf(), name));

    expect(output).toContain("Upload refused");
    expect(output).toContain("Document imported");
    for (const secret of [sentence, "private content", name, "%PDF"]) {
      expect(output).not.toContain(secret);
    }
  });
});
