import { eq, sql } from "drizzle-orm";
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

import { getDb } from "@/shared/db/client";
import {
  chunks,
  conversations,
  documents,
  messages,
  messageSources,
} from "@/shared/db/schema";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import { getDocuments, removeDocument, searchChunks } from "../index";
import { saveReadyDocument, startDocument } from "./documents";

// The handlers of /api/documents, without the guard that src/app puts around
// them. tests/documents-api.integration.test.ts has the guarded routes.

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
});

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");
  // The import and search logs.
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
});

afterEach(async () => {
  await getDb().delete(documents);
  await getDb().delete(conversations);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await closePool();
  await database?.drop();
});

async function addReady(name: string): Promise<string> {
  const started = await startDocument(name);
  if (!started.ok) throw new Error(started.error.code);
  const saved = await saveReadyDocument(started.value, {
    pageCount: 1,
    chunks: [
      {
        page: 1,
        position: 0,
        content: `Secret text of ${name}`,
        embedding: Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
      },
    ],
  });
  if (!saved.ok) throw new Error(saved.error.code);
  return started.value;
}

const remove = (id: string) =>
  removeDocument(
    new Request(`http://localhost/api/documents/${id}`, { method: "DELETE" }),
    { params: Promise.resolve({ id }) },
  );

async function searchedNames(): Promise<string[]> {
  const result = await searchChunks("text");
  if (!result.ok) throw new Error(result.error.code);
  return result.value.chunks.map((chunk) => chunk.documentName);
}

describe("GET /api/documents", () => {
  it("returns all documents as an array, newest first, without text", async () => {
    const older = await addReady("older.pdf");
    await getDb()
      .update(documents)
      .set({ createdAt: sql`'2026-01-01T10:20:30.400Z'` })
      .where(eq(documents.id, older));
    const [{ id: failed }] = await getDb()
      .insert(documents)
      .values({
        name: "scan.pdf",
        status: "failed",
        errorCode: "NO_TEXT_FOUND",
        createdAt: sql`'2026-02-01T00:00:00Z'`,
      })
      .returning({ id: documents.id });

    const response = await getDocuments();

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toStrictEqual([
      {
        id: failed,
        name: "scan.pdf",
        status: "failed",
        pageCount: null,
        errorCode: "NO_TEXT_FOUND",
        createdAt: "2026-02-01T00:00:00.000Z",
      },
      {
        id: older,
        name: "older.pdf",
        status: "ready",
        pageCount: 1,
        errorCode: null,
        createdAt: "2026-01-01T10:20:30.400Z",
      },
    ]);
    expect(text).not.toContain("Secret text");
  });

  it("returns an empty list when there is no document", async () => {
    const response = await getDocuments();

    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual([]);
  });

  it("marks a document processing for over 10 minutes as failed", async () => {
    await getDb()
      .insert(documents)
      .values({
        name: "stuck.pdf",
        status: "processing",
        createdAt: sql`now() - interval '10 minutes 1 second'`,
      });

    const response = await getDocuments();

    expect(await response.json()).toMatchObject([
      { status: "failed", errorCode: "PROCESSING_TIMEOUT" },
    ]);
  });
});

describe("DELETE /api/documents/{id}", () => {
  it("answers 204 with no body", async () => {
    const id = await addReady("manual.pdf");

    const response = await remove(id);

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(await getDb().select().from(documents)).toEqual([]);
  });

  it("deletes a document that is processing", async () => {
    const started = await startDocument("importing.pdf");
    if (!started.ok) throw new Error(started.error.code);

    expect((await remove(started.value)).status).toBe(204);
  });

  it("takes the document out of the search", async () => {
    const id = await addReady("deleted.pdf");
    await addReady("kept.pdf");
    expect(await searchedNames()).toContain("deleted.pdf");

    await remove(id);

    expect(await searchedNames()).toEqual(["kept.pdf"]);
  });

  it("keeps the excerpt of an existing message source", async () => {
    const id = await addReady("manual.pdf");
    const [chunk] = await getDb().select().from(chunks);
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
    await getDb().insert(messageSources).values({
      messageId: message.id,
      chunkId: chunk.id,
      citationNumber: 1,
      documentName: "manual.pdf",
      page: 1,
      excerpt: "The excerpt",
      score: 0.8,
    });

    await remove(id);

    expect(await getDb().select().from(messageSources)).toMatchObject([
      { documentName: "manual.pdf", excerpt: "The excerpt", chunkId: null },
    ]);
  });

  it.each([
    ["an unknown id", "00000000-0000-4000-8000-000000000000"],
    ["an id that is not a UUID", "not-a-uuid"],
  ])("answers 404 for %s", async (_, id) => {
    await addReady("manual.pdf");

    const response = await remove(id);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "This document no longer exists.",
        requestId: expect.any(String),
      },
    });
    expect(await getDb().select().from(documents)).toHaveLength(1);
  });
});
