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
import {
  chunks,
  conversations,
  documents,
  messages,
  messageSources,
} from "@/shared/db/schema";
import { logger } from "@/shared/lib/logger";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import * as publicApi from "../index";
import { failDocument, saveReadyDocument, startDocument } from "./documents";

const { deleteDocument, listDocuments } = publicApi;

// The rows of documents against a real database (ADR 0003).

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // Chunks, messages and sources go with their parents.
  await getDb().delete(documents);
  await getDb().delete(conversations);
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
      }, 4000);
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

  it("expires when the documents are listed", async () => {
    const stale = await addDocument({ createdAt: ago("10 minutes 1 second") });

    expect(await listDocuments()).toEqual([
      expect.objectContaining({
        id: stale,
        status: "failed",
        errorCode: "PROCESSING_TIMEOUT",
        pageCount: null,
      }),
    ]);
  });

  it("is listed as processing before 10 minutes", async () => {
    const recent = await addDocument({ createdAt: ago("9 minutes 50 seconds") });
    const before = await row(recent);

    expect(await listDocuments()).toMatchObject([{ status: "processing" }]);

    expect(await row(recent)).toEqual(before);
  });

  it("is expired by one statement before the documents are listed", async () => {
    const query = vi.spyOn(getPool(), "query");

    await listDocuments();

    const statements = query.mock.calls.map(
      ([config]) => (config as unknown as { text: string }).text,
    );
    expect(statements).toEqual([
      expect.stringMatching(/^update "documents" .* where .*now\(\)/),
      expect.stringMatching(/^select /),
    ]);
  });

  it("is expired by one statement before another one starts", async () => {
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

    const { name, status, pageCount, errorCode, createdAt } = await row(id);
    expect(result).toStrictEqual({
      ok: true,
      value: { id, name, status, pageCount, errorCode, createdAt },
    });
    expect({ status, pageCount }).toEqual({ status: "ready", pageCount: 3 });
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

describe("listDocuments", () => {
  it("returns an empty list on an empty database", async () => {
    expect(await listDocuments()).toEqual([]);
  });

  it("returns the summaries of all documents, newest first", async () => {
    const createdAt = (day: number) => sql.raw(`'2026-01-0${day}T00:00:00Z'`);
    // Inserted out of order. Two share a time, so the id decides.
    const failed = await addDocument({
      id: "00000000-0000-4000-8000-000000000002",
      name: "failed.pdf",
      status: "failed",
      errorCode: "NOT_A_PDF",
      createdAt: createdAt(2),
    });
    const processing = await addDocument({ name: "processing.pdf" });
    const oldest = await addDocument({
      name: "oldest.pdf",
      status: "ready",
      pageCount: 1,
      createdAt: createdAt(1),
    });
    const ready = await addDocument({
      id: "00000000-0000-4000-8000-000000000001",
      name: "ready.pdf",
      status: "ready",
      pageCount: 4,
      createdAt: createdAt(2),
    });

    const listed = await listDocuments();

    expect(listed.map((document) => document.id)).toEqual([
      processing,
      ready,
      failed,
      oldest,
    ]);
    expect(listed[1]).toStrictEqual({
      id: ready,
      name: "ready.pdf",
      status: "ready",
      pageCount: 4,
      errorCode: null,
      createdAt: new Date("2026-01-02T00:00:00Z"),
    });
    expect(listed[2]).toMatchObject({
      status: "failed",
      pageCount: null,
      errorCode: "NOT_A_PDF",
    });
  });
});

describe("deleteDocument", () => {
  const notFound = {
    ok: false,
    error: { code: "NOT_FOUND", message: expect.any(String) },
  };

  it.each(["processing", "ready", "failed"] as const)(
    "removes a document that is %s, with its chunks",
    async (status) => {
      const id = await addDocument({ status });
      const other = await addDocument({ status: "ready" });
      for (const documentId of [id, other]) {
        await getDb()
          .insert(chunks)
          .values({ ...newChunks(1)[0], documentId });
      }

      expect(await deleteDocument(id)).toEqual({ ok: true });

      expect((await rows()).map((document) => document.id)).toEqual([other]);
      expect((await storedChunks()).map((chunk) => chunk.documentId)).toEqual([
        other,
      ]);
    },
  );

  it("keeps the message sources, with a null chunk_id", async () => {
    const id = await start();
    await saveReadyDocument(id, { pageCount: 1, chunks: newChunks(1) });
    const [chunk] = await storedChunks();
    const [conversation] = await getDb()
      .insert(conversations)
      .values({ visitorId: "0b7e6a52-5f0e-4a1f-9d55-3c1f2a9b8e10" })
      .returning();
    const [message] = await getDb()
      .insert(messages)
      .values({
        conversationId: conversation.id,
        role: "assistant",
        content: "answer",
      })
      .returning();
    const [source] = await getDb()
      .insert(messageSources)
      .values({
        messageId: message.id,
        chunkId: chunk.id,
        citationNumber: 1,
        documentName: "manual.pdf",
        page: 1,
        excerpt: "Chunk 0",
        score: 0.8,
      })
      .returning();

    await deleteDocument(id);

    expect(await getDb().select().from(messageSources)).toEqual([
      { ...source, chunkId: null },
    ]);
  });

  it.each([
    "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d",
    "not-a-uuid",
    "",
    "1' OR '1'='1",
  ])("returns NOT_FOUND for %j", async (id) => {
    const kept = await addDocument();

    expect(await deleteDocument(id)).toEqual(notFound);

    expect((await rows()).map((document) => document.id)).toEqual([kept]);
  });
});

describe("the public API", () => {
  it("exports import, search, listing, deletion, their handlers, the list and the chunk limit only", () => {
    expect(Object.keys(publicApi).sort()).toEqual([
      "DocumentsPanel",
      "deleteDocument",
      "getDocuments",
      "ingestDocument",
      "listDocuments",
      "maxChunkTokens",
      "removeDocument",
      "searchChunks",
      "uploadDocument",
    ]);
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
    await failDocument(id, "NOT_A_PDF");
    await listDocuments();
    await deleteDocument(id);
    await deleteDocument("secret-name.pdf");

    // Only what this test logged itself, without the query's parameters.
    expect(output.trim().split("\n")).toHaveLength(1);
    expect(output).toContain('"msg":"Import failed"');
    expect(output).not.toContain("secret");
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
