import { asc, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  createFakeProvider,
  type AiErrorCode,
  type AiProvider,
} from "@/shared/ai";
import { getDb } from "@/shared/db/client";
import { chunks, documents, usageDaily } from "@/shared/db/schema";
import { err } from "@/shared/lib/result";

import { buildPdf } from "../../../../tests/support/build-pdf";
import { createTestDatabase } from "../../../../tests/support/database";
import { readPdfPages } from "../../../../tests/support/pdf-pages";
import { closePool } from "../../../../tests/support/pool";
import { databaseUrl, runOnServer } from "../../../../tests/support/server";
import { deleteDocument, ingestDocument, listDocuments } from "../index";
import { countTokens } from "./count-tokens";
import { importDocument } from "./ingest-document";

// The whole import against a real database, with the fake provider.

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await getDb().delete(documents);
  await getDb().delete(usageDaily);
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

const rows = () => getDb().select().from(documents);
const storedChunks = () =>
  getDb().select().from(chunks).orderBy(asc(chunks.position));

const fixture = (name: string) =>
  new URL(`../../../../fixtures/${name}`, import.meta.url);

const pdf = () => buildPdf([["Refunds take five days."]]);
const corrupt = () => Buffer.from("%PDF-1.7 garbage garbage");

const failure = (code: string) => ({
  ok: false,
  error: { code, message: expect.any(String) },
});

/** The fake, with `before` run while the embedding call is in progress. */
function providerThat(
  before: (signal?: AbortSignal) => unknown,
  fake = createFakeProvider(),
): AiProvider {
  return {
    ...fake,
    async embed(texts, signal) {
      await before(signal);
      return fake.embed(texts);
    },
  };
}

function run(
  {
    provider = createFakeProvider(),
    signal = new AbortController().signal,
  }: { provider?: AiProvider; signal?: AbortSignal } = {},
  bytes: Uint8Array = pdf(),
  name = "manual.pdf",
) {
  return importDocument({ name, bytes }, { provider, signal });
}

async function expectFailedRow(errorCode: string) {
  expect(await rows()).toEqual([
    expect.objectContaining({ status: "failed", errorCode }),
  ]);
  expect(await storedChunks()).toEqual([]);
}

/** The output of the logger, and of anything else that writes. */
function captureOutput() {
  let output = "";
  const capture = (chunk: unknown) => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);

  return {
    text: () => output,
    lines: () =>
      output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

describe("ingestDocument", () => {
  it.each([
    "refund-policy.pdf",
    "shipping-policy.pdf",
    "warranty-policy.pdf",
    "account-help.pdf",
  ])("imports %s as a ready document with its chunks", async (name) => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const pages = readPdfPages(fixture(name));

    const result = await ingestDocument({
      name,
      bytes: readFileSync(fixture(name)),
    });

    expect(timeout).toHaveBeenCalledWith(200_000);
    const [summary] = await listDocuments();
    expect(result).toStrictEqual({ ok: true, value: summary });
    expect(summary).toMatchObject({
      name,
      status: "ready",
      pageCount: pages.length,
      errorCode: null,
    });
    const stored = await storedChunks();
    expect(stored.map((chunk) => chunk.position)).toEqual([...stored.keys()]);
    expect(new Set(stored.map((chunk) => chunk.page))).toEqual(
      new Set(pages.map((_, index) => index + 1)),
    );
    // Without spaces, which the two readers of the PDF place differently.
    const squeezed = (text: string) => text.replace(/\s+/g, "");
    const expected = await createFakeProvider().embed(
      stored.map((chunk) => chunk.content),
    );
    if (!expected.ok) throw new Error(expected.error.code);
    for (const [index, chunk] of stored.entries()) {
      expect(chunk.documentId).toBe(summary.id);
      expect(chunk.embedding).toHaveLength(1536);
      // The column holds single precision floats.
      const vector = expected.value.vectors[index];
      const differences = chunk.embedding.map((value, i) =>
        Math.abs(value - vector[i]),
      );
      expect(Math.max(...differences)).toBeLessThan(1e-6);
      expect(squeezed(pages[chunk.page - 1].join(""))).toContain(
        squeezed(chunk.content),
      );
    }
  });

  it("imports under the signal of its 200 seconds", async () => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(
        AbortSignal.abort(new DOMException("Too late", "TimeoutError")),
      );

    const result = await ingestDocument({ name: "manual.pdf", bytes: pdf() });

    expect(timeout).toHaveBeenCalledWith(200_000);
    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it("stops at a signal of the caller that fires before the 200 seconds", async () => {
    const result = await ingestDocument(
      { name: "manual.pdf", bytes: pdf() },
      AbortSignal.abort(new DOMException("Too late", "TimeoutError")),
    );

    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it("stops at its 200 seconds while the signal of the caller is open", async () => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(
        AbortSignal.abort(new DOMException("Too late", "TimeoutError")),
      );

    const result = await ingestDocument(
      { name: "manual.pdf", bytes: pdf() },
      new AbortController().signal,
    );

    expect(timeout).toHaveBeenCalledWith(200_000);
    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it("imports while neither signal has fired", async () => {
    const result = await ingestDocument(
      { name: "manual.pdf", bytes: pdf() },
      new AbortController().signal,
    );

    expect(result.ok).toBe(true);
  });

  it("creates two documents for the same file imported twice", async () => {
    const input = { name: "manual.pdf", bytes: pdf() };

    const first = await ingestDocument(input);
    const second = await ingestDocument(input);

    expect([first.ok, second.ok]).toEqual([true, true]);
    expect((await rows()).map((row) => row.status)).toEqual(["ready", "ready"]);
    expect(await storedChunks()).toHaveLength(2);
  });

  it("stores the name without its directories and control characters", async () => {
    await ingestDocument({
      name: "C:\\docs/private\\man\u0000ual.pdf",
      bytes: pdf(),
    });

    expect(await rows()).toEqual([
      expect.objectContaining({ name: "manual.pdf", status: "ready" }),
    ]);
  });

  it("fails on an invalid AI configuration before it creates a row", async () => {
    const globals = globalThis as { suppotAiProvider?: unknown };
    delete globals.suppotAiProvider;
    vi.stubEnv("AI_PROVIDER", "unknown");
    // The configuration is cached, so the modules are loaded anew.
    vi.resetModules();

    try {
      const fresh = await import("../index");

      await expect(
        fresh.ingestDocument({ name: "manual.pdf", bytes: pdf() }),
      ).rejects.toMatchObject({ name: "ConfigError" });
      expect(await rows()).toEqual([]);
    } finally {
      vi.stubEnv("AI_PROVIDER", "fake");
      vi.resetModules();
    }
  });
});

describe("the checks before the row", () => {
  it.each([
    ["DOCUMENT_TOO_LARGE", new Uint8Array(10 * 1024 * 1024 + 1)],
    ["NOT_A_PDF", Buffer.from("plain text")],
  ])("returns %s and creates no row, also while busy", async (code, bytes) => {
    expect(await run({}, bytes)).toEqual(failure(code));
    expect(await rows()).toEqual([]);

    await getDb()
      .insert(documents)
      .values({ name: "other.pdf", status: "processing" });

    expect(await run({}, bytes)).toEqual(failure(code));
    expect(await rows()).toHaveLength(1);
  });

  it("returns PROCESSING_BUSY and creates no row while one is processing", async () => {
    await getDb()
      .insert(documents)
      .values({ name: "other.pdf", status: "processing" });

    expect(await run()).toEqual(failure("PROCESSING_BUSY"));

    expect((await rows()).map((row) => row.name)).toEqual(["other.pdf"]);
  });
});

describe("an expected failure after the row", () => {
  it.each([
    ["NOT_A_PDF", "a corrupt file", corrupt()],
    [
      "PDF_ENCRYPTED",
      "an encrypted file",
      readFileSync(
        new URL(
          "../../../../tests/support/pdf/password-protected.pdf",
          import.meta.url,
        ),
      ),
    ],
    [
      "TOO_MANY_PAGES",
      "201 pages",
      buildPdf(Array.from({ length: 201 }, () => ["text"])),
    ],
    ["NO_TEXT_FOUND", "a file without text", buildPdf([[]])],
  ])("stores and returns %s for %s", async (code, _, bytes) => {
    expect(await run({}, bytes)).toEqual(failure(code));

    await expectFailedRow(code);
  });

  it.each<[AiErrorCode, string]>([
    ["RATE_LIMITED", "EMBEDDING_FAILED"],
    ["QUOTA_EXHAUSTED", "EMBEDDING_FAILED"],
    ["UNAVAILABLE", "EMBEDDING_FAILED"],
    ["INVALID_REQUEST", "EMBEDDING_FAILED"],
    ["TIMEOUT", "PROCESSING_TIMEOUT"],
  ])("maps the provider's %s to %s, and logs it", async (embedError, code) => {
    const output = captureOutput();

    const result = await run({
      provider: createFakeProvider({ embedError }),
    });

    expect(result).toEqual(failure(code));
    await expectFailedRow(code);
    const [{ id }] = await rows();
    expect(output.lines()).toEqual([
      expect.objectContaining({
        documentId: id,
        errorCode: code,
        providerCode: embedError,
        pageCount: 1,
        chunkCount: 1,
        tokenCount: expect.any(Number),
        durationMs: expect.any(Number),
      }),
    ]);
  });
});

describe("the deadline", () => {
  const abort = (controller: AbortController) =>
    controller.abort(new DOMException("Too late", "TimeoutError"));

  it("stops the extraction", async () => {
    const provider = createFakeProvider();
    const embed = vi.spyOn(provider, "embed");

    const result = await run({ provider, signal: AbortSignal.timeout(1) });

    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    expect(embed).not.toHaveBeenCalled();
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it("is given to the embedding call", async () => {
    const { signal } = new AbortController();
    let given: AbortSignal | undefined;
    const provider = providerThat((received) => {
      given = received;
    });

    expect((await run({ provider, signal })).ok).toBe(true);

    expect(given).toBe(signal);
  });

  it("wins over the code of a cancelled embedding call", async () => {
    const controller = new AbortController();
    const provider: AiProvider = {
      ...createFakeProvider(),
      async embed() {
        abort(controller);
        return err("UNAVAILABLE", "Cancelled.");
      },
    };

    const result = await run({ provider, signal: controller.signal });

    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it("is checked again before the final transaction", async () => {
    const controller = new AbortController();
    const provider = providerThat(() => abort(controller));

    const result = await run({ provider, signal: controller.signal });

    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it("is noticed when it passed without the event loop turning", async () => {
    const signal = AbortSignal.timeout(3000);
    const end = Date.now() + 3100;
    const provider = providerThat(() => {
      while (Date.now() < end);
    });

    const result = await run({ provider, signal });

    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });
});

describe("the row during the embedding call", () => {
  it("is visible as processing, and no transaction is open", async () => {
    const other = new Client({ connectionString: database.url });
    await other.connect();
    let seen: unknown;

    try {
      const provider = providerThat(async () => {
        // NOWAIT fails if a transaction holds the row.
        const row = await other.query(
          "SELECT status FROM documents FOR UPDATE NOWAIT",
        );
        const open = await other.query(
          `SELECT count(*)::int AS count FROM pg_stat_activity
           WHERE datname = current_database() AND xact_start IS NOT NULL
             AND pid <> pg_backend_pid() AND backend_type = 'client backend'`,
        );
        seen = { rows: row.rows, open: open.rows[0].count };
      });

      expect((await run({ provider })).ok).toBe(true);
    } finally {
      await other.end();
    }

    expect(seen).toEqual({ rows: [{ status: "processing" }], open: 0 });
  });

  const expire = async () => {
    await getDb()
      .update(documents)
      .set({ createdAt: new Date(Date.now() - 11 * 60_000) });
    await listDocuments();
  };
  const remove = async () => {
    const [{ id }] = await rows();
    await deleteDocument(id);
  };
  const succeeding = (hook: () => Promise<void>) => providerThat(hook);
  const failing = (hook: () => Promise<void>) =>
    providerThat(hook, createFakeProvider({ embedError: "UNAVAILABLE" }));

  it.each([
    ["succeeds", succeeding],
    ["fails", failing],
  ])("returns PROCESSING_TIMEOUT if it expired and the call %s", async (_, of) => {
    const result = await run({ provider: of(expire) });

    expect(result).toEqual(failure("PROCESSING_TIMEOUT"));
    await expectFailedRow("PROCESSING_TIMEOUT");
  });

  it.each([
    ["succeeds", succeeding],
    ["fails", failing],
  ])("returns DOCUMENT_DELETED if it was deleted and the call %s", async (_, of) => {
    const result = await run({ provider: of(remove) });

    expect(result).toEqual(failure("DOCUMENT_DELETED"));
    expect(await rows()).toEqual([]);
    expect(await storedChunks()).toEqual([]);
  });
});

describe("the monthly cap", () => {
  // About 2,000 tokens, so that one and two times the count differ in cost.
  const longPdf = () =>
    buildPdf(
      Array.from({ length: 10 }, () =>
        Array.from({ length: 40 }, () => "Refunds take five days."),
      ),
    );
  // The default embedding model: 20,000 millionths of a dollar per 1M tokens.
  const costOf = (tokens: number) => Math.ceil((tokens * 20_000) / 1_000_000);
  // The default of MONTHLY_COST_CAP_USD, in millionths of a dollar.
  const cap = 3_000_000;

  const usageRows = () => getDb().select().from(usageDaily);
  const reachCap = () =>
    getDb()
      .insert(usageDaily)
      .values({
        date: new Date().toISOString().slice(0, 10),
        subject: "global",
        costMicros: cap,
      });

  /** The fake, which reports `inputTokens` as the real usage. */
  const reporting = (
    inputTokens: number,
    before: () => unknown = () => {},
    vectors?: number[][],
  ): AiProvider => {
    const fake = createFakeProvider();
    return {
      ...fake,
      async embed(texts) {
        await before();
        const embedded = await fake.embed(texts);
        if (!embedded.ok) return embedded;
        return {
          ok: true,
          value: {
            vectors: vectors ?? embedded.value.vectors,
            usage: { inputTokens, outputTokens: 0 },
          },
        };
      },
    };
  };

  it("reserves twice the tokens of the chunks before the embedding, then settles", async () => {
    let during: unknown;
    const provider = reporting(100, async () => {
      during = await usageRows();
    });

    expect((await run({ provider }, longPdf())).ok).toBe(true);

    const tokens = (await storedChunks()).reduce(
      (sum, chunk) => sum + countTokens(chunk.content),
      0,
    );
    expect(costOf(2 * tokens)).toBeGreaterThan(costOf(tokens));
    expect(during).toMatchObject([
      { subject: "global", costMicros: costOf(2 * tokens), inputTokens: 0 },
    ]);
    expect(await usageRows()).toMatchObject([
      { costMicros: costOf(100), inputTokens: 100, outputTokens: 0 },
    ]);
  });

  const deleteRow = async () => {
    const [{ id }] = await rows();
    await deleteDocument(id);
  };

  it.each([
    ["the document was deleted meanwhile", "DOCUMENT_DELETED"],
    ["the deadline passed meanwhile", "PROCESSING_TIMEOUT"],
  ])("settles also when %s", async (_, code) => {
    const controller = new AbortController();
    const provider = reporting(100, () =>
      code === "DOCUMENT_DELETED"
        ? deleteRow()
        : controller.abort(new DOMException("Too late", "TimeoutError")),
    );

    const result = await run(
      { provider, signal: controller.signal },
      longPdf(),
    );

    expect(result).toEqual(failure(code));
    expect(await storedChunks()).toEqual([]);
    expect(await usageRows()).toMatchObject([
      { costMicros: costOf(100), inputTokens: 100 },
    ]);
  });

  it("settles also when the save throws", async () => {
    // The vector column rejects these.
    const provider = reporting(100, undefined, [[1, 2, 3]]);

    await expect(run({ provider })).rejects.toThrow();

    await expectFailedRow("INTERNAL_ERROR");
    expect(await usageRows()).toMatchObject([
      { costMicros: costOf(100), inputTokens: 100 },
    ]);
  });

  it.each<AiErrorCode>(["UNAVAILABLE", "TIMEOUT"])(
    "keeps the reservation when the embedding ends with %s",
    async (embedError) => {
      let reserved: unknown;
      const provider = providerThat(
        async () => {
          reserved = await usageRows();
        },
        createFakeProvider({ embedError }),
      );

      expect((await run({ provider }, longPdf())).ok).toBe(false);

      expect(reserved).toMatchObject([{ inputTokens: 0 }]);
      expect(await usageRows()).toEqual(reserved);
      expect((await usageRows())[0].costMicros).toBeGreaterThan(0);
    },
  );

  it.each([
    ["a PDF without text", buildPdf([[]])],
    ["a corrupt file", corrupt()],
    ["a file that is not a PDF", Buffer.from("plain text")],
  ])("reserves nothing for %s", async (_, bytes) => {
    expect((await run({}, bytes)).ok).toBe(false);

    expect(await usageRows()).toEqual([]);
  });

  it("refuses the import at the cap, without an embedding or a chunk", async () => {
    await reachCap();
    const before = await usageRows();
    const provider = createFakeProvider();
    const embed = vi.spyOn(provider, "embed");

    const result = await run({ provider });

    expect(result).toEqual(failure("DEMO_PAUSED"));
    expect(embed).not.toHaveBeenCalled();
    await expectFailedRow("DEMO_PAUSED");
    expect(await usageRows()).toEqual(before);
  });

  it("does not block the next import with a refused one", async () => {
    await reachCap();
    await run();

    expect(await run()).toEqual(failure("DEMO_PAUSED"));
    await getDb().delete(usageDaily);
    expect((await run()).ok).toBe(true);

    expect((await rows()).map((row) => row.status).sort()).toEqual([
      "failed",
      "failed",
      "ready",
    ]);
  });

  it("fails the document and makes no embedding when the reservation throws", async () => {
    const provider = createFakeProvider();
    const embed = vi.spyOn(provider, "embed");
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await runOnServer(
      database.url,
      "ALTER TABLE usage_daily RENAME TO usage_daily_away",
    );

    try {
      await expect(run({ provider })).rejects.toMatchObject({
        cause: { code: "42P01" },
      });
    } finally {
      await runOnServer(
        database.url,
        "ALTER TABLE usage_daily_away RENAME TO usage_daily",
      );
    }

    expect(embed).not.toHaveBeenCalled();
    await expectFailedRow("INTERNAL_ERROR");
  });
});

describe("an unexpected exception after the row", () => {
  // The vector column rejects these, so the insert of the chunks fails.
  const shortVectors: AiProvider = {
    ...createFakeProvider(),
    async embed(texts) {
      return {
        ok: true,
        value: {
          vectors: texts.map(() => [1, 2, 3]),
          usage: { inputTokens: 1, outputTokens: 0 },
        },
      };
    },
  };

  it("marks the document failed with INTERNAL_ERROR and is thrown", async () => {
    await expect(run({ provider: shortVectors })).rejects.toMatchObject({
      cause: { code: "22000" },
    });

    await expectFailedRow("INTERNAL_ERROR");
    expect(await listDocuments()).toMatchObject([
      { errorCode: "INTERNAL_ERROR" },
    ]);
  });

  it("is still the one thrown when the database cannot be reached", async () => {
    const original = new Error("The original failure");
    const name = new URL(database.url).pathname.slice(1);
    const asAdmin = (statement: string) =>
      runOnServer(databaseUrl(database.url, "postgres"), statement);
    const provider = providerThat(async () => {
      await asAdmin(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
      await asAdmin(
        `SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity
         WHERE datname = '${name}'`,
      );
      throw original;
    });
    const output = captureOutput();

    try {
      await expect(run({ provider })).rejects.toBe(original);
    } finally {
      await asAdmin(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
    }

    expect(output.text()).toContain("could not be marked as failed");
    expect(await rows()).toMatchObject([{ status: "processing" }]);
  });
});

describe("the logs", () => {
  const marker = "MARKERSECRET";
  const name = `${marker}-name.pdf`;
  const marked = () => buildPdf([[`The ${marker} is in the text.`]]);

  it("hold ids, counts, durations and codes, never text or names", async () => {
    const output = captureOutput();
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method),
    );

    const imported = await run({}, marked(), name);
    await run(
      { provider: createFakeProvider({ embedError: "UNAVAILABLE" }) },
      marked(),
      name,
    );
    await run({}, Buffer.from(`%PDF-1.7 ${marker} garbage`), name);
    await run({}, Buffer.from(marker), name);
    await expect(
      run(
        {
          provider: {
            ...createFakeProvider(),
            async embed() {
              return {
                ok: true,
                value: {
                  vectors: [[1]],
                  usage: { inputTokens: 1, outputTokens: 0 },
                },
              };
            },
          },
        },
        marked(),
        name,
      ),
    ).rejects.toThrow();

    expect(output.text()).not.toContain(marker);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    if (!imported.ok) throw new Error(imported.error.code);
    expect(output.lines()).toContainEqual(
      expect.objectContaining({
        msg: "Document imported",
        documentId: imported.value.id,
        pageCount: 1,
        chunkCount: 1,
        tokenCount: expect.any(Number),
        inputTokens: expect.any(Number),
        extractMs: expect.any(Number),
        embedMs: expect.any(Number),
        durationMs: expect.any(Number),
      }),
    );
    expect(output.lines()).toContainEqual(
      expect.objectContaining({ errorCode: "INTERNAL_ERROR" }),
    );
    const [{ name: stored }] = await getDb()
      .select({ name: documents.name })
      .from(documents)
      .where(eq(documents.id, imported.value.id));
    expect(stored).toBe(name);
  });
});
