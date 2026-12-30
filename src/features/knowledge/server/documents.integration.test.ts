import { asc, eq, sql, type SQL } from "drizzle-orm";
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

import { getDb, getPool } from "@/shared/db/client";
import { chunks, documents } from "@/shared/db/schema";
import { logger } from "@/shared/lib/logger";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import { failDocument, saveReadyDocument, startDocument } from "./documents";

// The rows of documents against a real database (ADR 0003).

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // Chunks go with their documents.
  await getDb().delete(documents);
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

const busy = {
  ok: false,
  error: { code: "PROCESSING_BUSY", message: expect.any(String) },
};
const notProcessing = {
  ok: false,
  error: { code: "NOT_PROCESSING", message: expect.any(String) },
};

const ago = (interval: string) =>
  sql`now() - ${sql.raw(`interval '${interval}'`)}`;

async function addDocument(
  values: Partial<Omit<typeof documents.$inferInsert, "createdAt">> & {
    createdAt?: SQL;
  } = {},
): Promise<string> {
  const [{ id }] = await getDb()
    .insert(documents)
    .values({ name: "manual.pdf", status: "processing", ...values })
    .returning({ id: documents.id });
  return id;
}

async function row(id: string) {
  const [found] = await getDb()
    .select()
    .from(documents)
    .where(eq(documents.id, id));
  return found;
}

const rows = () => getDb().select().from(documents);

const storedChunks = () =>
  getDb().select().from(chunks).orderBy(asc(chunks.position));

async function start(name = "manual.pdf"): Promise<string> {
  const result = await startDocument(name);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const embedding: number[] = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0));

const newChunks = (count: number) =>
  Array.from({ length: count }, (_, position) => ({
    page: Math.floor(position / 10) + 1,
    position,
    content: `Chunk ${position}`,
    embedding,
  }));

describe("startDocument", () => {
  it("creates a row in processing and returns its id", async () => {
    const id = await start("refunds.pdf");

    expect(await rows()).toEqual([
      expect.objectContaining({
        id,
        name: "refunds.pdf",
        status: "processing",
        pageCount: null,
        errorCode: null,
      }),
    ]);
  });

  it("returns PROCESSING_BUSY and creates no row while one is processing", async () => {
    const id = await start();

    expect(await startDocument("other.pdf")).toEqual(busy);

    expect((await rows()).map((document) => document.id)).toEqual([id]);
  });

  it("gives one success and one PROCESSING_BUSY to two starts at once", async () => {
    const blocker = new Client({ connectionString: database.url });
    await blocker.connect();

    try {
      // An uncommitted row in processing holds both inserts at the unique
      // index, so that they are in flight together.
      await blocker.query("BEGIN");
      await blocker.query(
        "INSERT INTO documents (name, status) VALUES ('held', 'processing')",
      );
      const starts = Promise.all([
        startDocument("first.pdf"),
        startDocument("second.pdf"),
      ]);
      await vi.waitFor(async () => {
        // Inside a transaction the statistics are a snapshot.
        await blocker.query("SELECT pg_stat_clear_snapshot()");
        const { rows: waiting } = await blocker.query(
          `SELECT pid FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND query ILIKE 'insert into "documents"%'`,
        );
        expect(new Set(waiting.map(({ pid }) => pid)).size).toBe(2);
      });
      await blocker.query("ROLLBACK");

      const results = await starts;

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.filter((result) => !result.ok)).toEqual([busy]);
      expect(await rows()).toHaveLength(1);
    } finally {
      await blocker.end();
    }
  });

  it("throws a unique violation of another constraint", async () => {
    await addDocument({ name: "same.pdf", status: "ready" });
    await getDb().execute("CREATE UNIQUE INDEX test_name ON documents (name)");

    try {
      await expect(startDocument("same.pdf")).rejects.toMatchObject({
        cause: { code: "23505", constraint: "test_name" },
      });
    } finally {
      await getDb().execute("DROP INDEX test_name");
    }
  });

  it("throws any other database error", async () => {
    // PostgreSQL text cannot hold a NUL character.
    await expect(startDocument("a\u0000.pdf")).rejects.toMatchObject({
      cause: { code: "22021" },
    });
    expect(await rows()).toEqual([]);
  });
});

describe("a stale document", () => {
  it("expires when another one starts, which then succeeds", async () => {
    const stale = await addDocument({ createdAt: ago("10 minutes 1 second") });

    const id = await start();

    expect(await row(stale)).toMatchObject({
      status: "failed",
      errorCode: "PROCESSING_TIMEOUT",
    });
    expect(await row(id)).toMatchObject({ status: "processing" });
  });

  it("is not changed before 10 minutes", async () => {
    const recent = await addDocument({ createdAt: ago("9 minutes 50 seconds") });
    const before = await row(recent);

    expect(await startDocument("other.pdf")).toEqual(busy);

    expect(await row(recent)).toEqual(before);
  });

  it.each([
    ["far ahead", "2100-01-01"],
    ["far behind", "2000-01-01"],
  ])("is judged by the database clock, with the app's %s", async (_, date) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(date));
    const recent = await addDocument();

    expect(await startDocument("other.pdf")).toEqual(busy);
    expect(await row(recent)).toMatchObject({ status: "processing" });

    await getDb()
      .update(documents)
      .set({ createdAt: ago("11 minutes") });
    await start();
    expect(await row(recent)).toMatchObject({ status: "failed" });
  });

  it("is expired by one statement", async () => {
    const query = vi.spyOn(getPool(), "query");

    await start();

    const statements = query.mock.calls.map(
      ([config]) => (config as unknown as { text: string }).text,
    );
    expect(statements).toEqual([
      expect.stringMatching(/^update "documents" .* where .*now\(\)/),
      expect.stringMatching(/^insert into "documents"/),
    ]);
  });

  it("leaves documents that are not processing", async () => {
    const createdAt = ago("1 day");
    const ready = await addDocument({ status: "ready", createdAt });
    const failed = await addDocument({
      status: "failed",
      errorCode: "NOT_A_PDF",
      createdAt,
    });

    await start();

    expect(await row(ready)).toMatchObject({ status: "ready", errorCode: null });
    expect(await row(failed)).toMatchObject({ errorCode: "NOT_A_PDF" });
  });
});

describe("saveReadyDocument", () => {
  it("stores the chunks, the page count and the status", async () => {
    const id = await start();
    const saved = newChunks(2);

    const result = await saveReadyDocument(id, { pageCount: 3, chunks: saved });

    expect(result).toEqual({ ok: true });
    expect(await row(id)).toMatchObject({ status: "ready", pageCount: 3 });
    expect(await storedChunks()).toEqual(
      saved.map((chunk) => expect.objectContaining({ ...chunk, documentId: id })),
    );
  });

  it("stores 1,000 chunks", async () => {
    const id = await start();

    await saveReadyDocument(id, { pageCount: 100, chunks: newChunks(1000) });

    const stored = await storedChunks();
    expect(stored.map((chunk) => chunk.position)).toEqual(
      newChunks(1000).map((chunk) => chunk.position),
    );
  });

  it("stores nothing and keeps processing when one insert fails", async () => {
    const id = await start();
    const saved = newChunks(250);
    // A real failure in a later batch, after the first ones were inserted.
    saved[220] = { ...saved[220], embedding: [1, 2, 3] };

    await expect(
      saveReadyDocument(id, { pageCount: 25, chunks: saved }),
    ).rejects.toThrow();

    expect(await storedChunks()).toEqual([]);
    expect(await row(id)).toMatchObject({
      status: "processing",
      pageCount: null,
    });
  });
});

describe("failDocument", () => {
  it("marks a document in processing as failed with the code", async () => {
    const id = await start();

    expect(await failDocument(id, "NO_TEXT_FOUND")).toEqual({ ok: true });

    expect(await row(id)).toMatchObject({
      status: "failed",
      errorCode: "NO_TEXT_FOUND",
      pageCount: null,
    });
  });
});

describe.each([
  [
    "saveReadyDocument",
    (id: string) => saveReadyDocument(id, { pageCount: 1, chunks: newChunks(2) }),
  ],
  ["failDocument", (id: string) => failDocument(id, "NOT_A_PDF")],
])("%s on a document that is no longer processing", (_, finish) => {
  it("changes nothing when it has expired", async () => {
    const id = await addDocument({ createdAt: ago("11 minutes") });
    await start("next.pdf");
    const before = await row(id);

    expect(await finish(id)).toEqual(notProcessing);

    expect(await row(id)).toEqual(before);
    expect(await storedChunks()).toEqual([]);
  });

  it("changes nothing when it was deleted", async () => {
    const id = await start();
    await getDb().delete(documents).where(eq(documents.id, id));

    expect(await finish(id)).toEqual(notProcessing);

    expect(await rows()).toEqual([]);
    expect(await storedChunks()).toEqual([]);
  });
});

describe("logs", () => {
  it("hold no document name or text, also when a query fails", async () => {
    let output = "";
    const capture = (chunk: unknown) => {
      output += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method),
    );
    const id = await start("secret-name.pdf");
    await startDocument("secret-name.pdf");
    const chunk = { ...newChunks(1)[0], content: "secret text" };

    await saveReadyDocument(id, {
      pageCount: 1,
      chunks: [{ ...chunk, embedding: [1] }],
    }).catch((error) => logger.error({ err: error }, "Import failed"));
    await saveReadyDocument(id, { pageCount: 1, chunks: [chunk] });

    // Only what this test logged itself, without the query's parameters.
    expect(output.trim().split("\n")).toHaveLength(1);
    expect(output).toContain('"msg":"Import failed"');
    expect(output).not.toContain("secret");
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
