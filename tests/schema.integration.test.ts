import { asc, cosineDistance, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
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
  chunks,
  conversations,
  documents,
  messages,
  messageSources,
  usageDaily,
} from "@/shared/db/schema";

import { createTestDatabase } from "./support/database";

// The six tables as the migrations create them (ADR 0011), in one database.

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: Client;
let db: NodePgDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
  client = new Client({ connectionString: database.url });
  await client.connect();
  db = drizzle(client);
});

afterEach(async () => {
  vi.useRealTimers();
  // Chunks, messages and sources go with their parents.
  await db.delete(documents);
  await db.delete(conversations);
  await db.delete(usageDaily);
});

afterAll(async () => {
  await client?.end();
  await database?.drop();
});

async function catalog(statement: string): Promise<unknown[][]> {
  const { rows } = await client.query({ text: statement, rowMode: "array" });
  return rows;
}

/** A 1536-dimension vector that starts with the given values. */
const vector = (...start: number[]) =>
  Array.from({ length: 1536 }, (_, index) => start[index] ?? 0);

const newDocument = (
  status: (typeof documents.$inferInsert)["status"] = "ready",
) => ({ name: "manual.pdf", status });

async function addDocument() {
  const [document] = await db
    .insert(documents)
    .values(newDocument())
    .returning();
  return document;
}

async function addChunk(
  documentId: string,
  position = 0,
  embedding = vector(1),
) {
  const [chunk] = await db
    .insert(chunks)
    .values({ documentId, position, page: 1, content: "text", embedding })
    .returning();
  return chunk;
}

async function addConversation() {
  const [conversation] = await db
    .insert(conversations)
    .values({ visitorId: "0b7e6a52-5f0e-4a1f-9d55-3c1f2a9b8e10" })
    .returning();
  return conversation;
}

async function addMessage(conversationId: string) {
  const [message] = await db
    .insert(messages)
    .values({ conversationId, role: "assistant", content: "answer" })
    .returning();
  return message;
}

const source = (messageId: string, chunkId: string | null = null) => ({
  messageId,
  chunkId,
  citationNumber: 1,
  documentName: "manual.pdf",
  page: 7,
  excerpt: "Press the green button.",
  score: 0.8123456789,
});

const rejectedWith = (code: string, constraint?: string) => ({
  // Drizzle wraps the driver's error.
  cause: { code, ...(constraint && { constraint }) },
});

describe("the catalog", () => {
  const id = ["uuid", "not null", "gen_random_uuid()"];
  const timestamp = ["timestamp(3) with time zone", "not null", "now()"];
  const required = (type: string) => [type, "not null", null];
  const nullable = (type: string) => [type, "null", null];
  const counter = (type: string) => [type, "not null", "0"];

  const tables = {
    chunks: {
      id,
      document_id: required("uuid"),
      page: required("integer"),
      position: required("integer"),
      content: required("text"),
      embedding: required("vector(1536)"),
    },
    conversations: {
      id,
      visitor_id: required("uuid"),
      created_at: timestamp,
    },
    documents: {
      id,
      name: required("text"),
      status: required("document_status"),
      page_count: nullable("integer"),
      error_code: nullable("text"),
      created_at: timestamp,
      updated_at: timestamp,
    },
    message_sources: {
      id,
      message_id: required("uuid"),
      chunk_id: nullable("uuid"),
      citation_number: required("integer"),
      document_name: required("text"),
      page: required("integer"),
      excerpt: required("text"),
      score: required("double precision"),
    },
    messages: {
      id,
      conversation_id: required("uuid"),
      role: required("message_role"),
      content: required("text"),
      outcome: nullable("message_outcome"),
      created_at: timestamp,
      reply_to_id: nullable("uuid"),
    },
    usage_daily: {
      date: required("date"),
      subject: required("text"),
      questions: counter("integer"),
      input_tokens: counter("integer"),
      output_tokens: counter("integer"),
      cost_micros: counter("bigint"),
    },
  };

  it("has the six tables with these columns, types, nulls and defaults", async () => {
    const rows = await catalog(`
      SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod),
             CASE WHEN a.attnotnull THEN 'not null' ELSE 'null' END,
             pg_get_expr(d.adbin, d.adrelid)
      FROM pg_class c
      JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      ORDER BY c.relname, a.attnum`);

    expect(rows).toEqual(
      Object.entries(tables).flatMap(([table, columns]) =>
        Object.entries(columns).map(([column, rest]) => [
          table,
          column,
          ...rest,
        ]),
      ),
    );
  });

  it("has exactly these enum values", async () => {
    const rows = await catalog(`
      SELECT t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
      FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      GROUP BY t.typname ORDER BY t.typname`);

    expect(rows).toEqual([
      ["document_status", "processing,ready,failed"],
      ["message_outcome", "answered,not_found,error"],
      ["message_role", "user,assistant"],
    ]);
  });

  it("has exactly these indexes, none of them for vectors", async () => {
    const rows = await catalog(`
      SELECT indexname, regexp_replace(indexdef, '^.* USING ', ''),
             indexdef LIKE 'CREATE UNIQUE %'
      FROM pg_indexes WHERE schemaname = 'public'
      ORDER BY indexname COLLATE "C"`);

    expect(rows).toEqual([
      ["chunks_document_id_position_unique", 'btree (document_id, "position")', true],
      ["chunks_pkey", "btree (id)", true],
      ["conversations_created_at_index", "btree (created_at)", false],
      ["conversations_pkey", "btree (id)", true],
      [
        "documents_one_processing",
        "btree (status) WHERE (status = 'processing'::document_status)",
        true,
      ],
      ["documents_pkey", "btree (id)", true],
      ["message_sources_chunk_id_index", "btree (chunk_id)", false],
      ["message_sources_message_id_citation_number_unique", "btree (message_id, citation_number)", true],
      ["message_sources_pkey", "btree (id)", true],
      ["messages_conversation_id_index", "btree (conversation_id)", false],
      ["messages_outcome_created_at_index", "btree (outcome, created_at)", false],
      ["messages_pkey", "btree (id)", true],
      ["messages_reply_to_id_unique", "btree (reply_to_id)", true],
      ["usage_daily_date_subject_pk", "btree (date, subject)", true],
    ]);
  });
});

describe("constraints", () => {
  it("rejects a status outside the enum", async () => {
    await expect(
      db.insert(documents).values(newDocument("deleted" as never)),
    ).rejects.toMatchObject(rejectedWith("22P02"));
  });

  it("rejects a role and an outcome outside their enums", async () => {
    const { id: conversationId } = await addConversation();
    const message = { conversationId, content: "text" };

    await expect(
      db.insert(messages).values({ ...message, role: "system" as never }),
    ).rejects.toMatchObject(rejectedWith("22P02"));
    await expect(
      db
        .insert(messages)
        .values({ ...message, role: "user", outcome: "cancelled" as never }),
    ).rejects.toMatchObject(rejectedWith("22P02"));
  });

  it.each([1535, 1537])("rejects a vector of %i dimensions", async (length) => {
    const { id } = await addDocument();

    await expect(
      addChunk(id, 0, Array.from({ length }, () => 1)),
    ).rejects.toMatchObject({
      cause: { message: `expected 1536 dimensions, not ${length}` },
    });
  });

  it("allows one chunk per document and position", async () => {
    const first = await addDocument();
    const second = await addDocument();
    await addChunk(first.id, 0);
    await addChunk(first.id, 1);
    await addChunk(second.id, 0);

    await expect(addChunk(first.id, 0)).rejects.toMatchObject(
      rejectedWith("23505", "chunks_document_id_position_unique"),
    );
  });

  it("allows one source per message and citation number", async () => {
    const conversation = await addConversation();
    const first = await addMessage(conversation.id);
    const second = await addMessage(conversation.id);
    await db.insert(messageSources).values(source(first.id));
    await db
      .insert(messageSources)
      .values({ ...source(first.id), citationNumber: 2 });
    await db.insert(messageSources).values(source(second.id));

    await expect(
      db.insert(messageSources).values(source(first.id)),
    ).rejects.toMatchObject(
      rejectedWith(
        "23505",
        "message_sources_message_id_citation_number_unique",
      ),
    );
  });

  it("allows one reply per question, and many messages without one", async () => {
    const { id: conversationId } = await addConversation();
    const question = await addMessage(conversationId);
    await addMessage(conversationId);
    const reply = {
      conversationId,
      role: "assistant" as const,
      content: "answer",
      replyToId: question.id,
    };
    await db.insert(messages).values(reply);

    await expect(db.insert(messages).values(reply)).rejects.toMatchObject(
      rejectedWith("23505", "messages_reply_to_id_unique"),
    );
  });

  it("rejects a reply to a message that does not exist", async () => {
    const { id: conversationId } = await addConversation();

    await expect(
      db.insert(messages).values({
        conversationId,
        role: "assistant",
        content: "answer",
        replyToId: "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d",
      }),
    ).rejects.toMatchObject(
      rejectedWith("23503", "messages_reply_to_id_messages_id_fk"),
    );
  });

  it("allows one document in processing, and any number ready or failed", async () => {
    await db
      .insert(documents)
      .values(
        (["processing", "ready", "ready", "failed", "failed"] as const).map(
          newDocument,
        ),
      );

    await expect(
      db.insert(documents).values(newDocument("processing")),
    ).rejects.toMatchObject(
      rejectedWith("23505", "documents_one_processing"),
    );
    expect(await db.select().from(documents)).toHaveLength(5);
  });

  it("keeps one usage row per date and subject", async () => {
    const row = { date: "2026-03-01", subject: "global" };
    await db.insert(usageDaily).values(row);
    await db.insert(usageDaily).values({ ...row, subject: "visitor:a" });
    await db.insert(usageDaily).values({ ...row, date: "2026-03-02" });

    await expect(db.insert(usageDaily).values(row)).rejects.toMatchObject(
      rejectedWith("23505", "usage_daily_date_subject_pk"),
    );
  });
});

describe("values read through Drizzle", () => {
  it("reads a usage date as written and starts the counters at 0", async () => {
    await db
      .insert(usageDaily)
      .values({ date: "2026-03-01", subject: "global" });

    expect(await db.select().from(usageDaily)).toEqual([
      {
        date: "2026-03-01",
        subject: "global",
        questions: 0,
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 0,
      },
    ]);
  });

  it("stores a cost above 2^31 exactly, as a number", async () => {
    const costMicros = 2 ** 31 + 12_345;
    await db
      .insert(usageDaily)
      .values({ date: "2026-03-01", subject: "global", costMicros });

    const [row] = await db.select().from(usageDaily);

    expect(row.costMicros).toBe(costMicros);
  });

  it("finds a row by the Date the database gave it", async () => {
    const { createdAt } = await addConversation();

    expect(createdAt).toBeInstanceOf(Date);
    expect(
      await db
        .select()
        .from(conversations)
        .where(eq(conversations.createdAt, createdAt)),
    ).toHaveLength(1);
  });

  it("advances updated_at on an update, by the database clock", async () => {
    const past = new Date("2000-01-01T00:00:00.000Z");
    const [{ id }] = await db
      .insert(documents)
      .values({ ...newDocument(), updatedAt: past })
      .returning();
    const databaseNow = async () => {
      const { rows } = await client.query("SELECT now()::timestamptz(3)");
      return (rows[0].now as Date).getTime();
    };
    const before = await databaseNow();
    // A time taken from the app's clock would now be far in the past.
    vi.useFakeTimers({ toFake: ["Date"], now: past });

    const [updated] = await db
      .update(documents)
      .set({ status: "failed" })
      .where(eq(documents.id, id))
      .returning();

    vi.useRealTimers();
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(updated.updatedAt.getTime()).toBeLessThanOrEqual(
      await databaseNow(),
    );
  });

  it("returns the closest of three vectors first by cosine distance", async () => {
    const { id } = await addDocument();
    // By Euclidean distance, "between" would be closer than "same direction".
    const embeddings = {
      across: vector(0, 1),
      between: vector(1, 1),
      "same direction": vector(10, 1),
    };
    await db.insert(chunks).values(
      Object.entries(embeddings).map(([content, embedding], position) => ({
        documentId: id,
        page: 1,
        position,
        content,
        embedding,
      })),
    );

    const query = db
      .select({ content: chunks.content })
      .from(chunks)
      .orderBy(asc(cosineDistance(chunks.embedding, vector(1))));

    expect(query.toSQL().params).toEqual([JSON.stringify(vector(1))]);
    expect((await query).map((row) => row.content)).toEqual([
      "same direction",
      "between",
      "across",
    ]);
  });
});

describe("deletes", () => {
  it("deletes a document's chunks and keeps the sources without them", async () => {
    const document = await addDocument();
    const chunk = await addChunk(document.id);
    const message = await addMessage((await addConversation()).id);
    const [before] = await db
      .insert(messageSources)
      .values(source(message.id, chunk.id))
      .returning();

    await db.delete(documents).where(eq(documents.id, document.id));

    expect(await db.select().from(chunks)).toEqual([]);
    expect(await db.select().from(messageSources)).toEqual([
      { ...before, chunkId: null },
    ]);
  });

  it("deletes a conversation's messages and their sources", async () => {
    const conversation = await addConversation();
    const message = await addMessage(conversation.id);
    await db.insert(messageSources).values(source(message.id));

    await db
      .delete(conversations)
      .where(eq(conversations.id, conversation.id));

    expect(await db.select().from(messages)).toEqual([]);
    expect(await db.select().from(messageSources)).toEqual([]);
  });

  it("deletes a question's reply and the reply's sources", async () => {
    const { id: conversationId } = await addConversation();
    const question = await addMessage(conversationId);
    const [reply] = await db
      .insert(messages)
      .values({
        conversationId,
        role: "assistant",
        content: "answer",
        replyToId: question.id,
      })
      .returning();
    await db.insert(messageSources).values(source(reply.id));

    await db.delete(messages).where(eq(messages.id, question.id));

    expect(await db.select().from(messages)).toEqual([]);
    expect(await db.select().from(messageSources)).toEqual([]);
  });

  it("deletes a message's sources, and only those", async () => {
    const conversation = await addConversation();
    const deleted = await addMessage(conversation.id);
    const kept = await addMessage(conversation.id);
    await db.insert(messageSources).values([
      source(deleted.id),
      source(kept.id),
    ]);

    await db.delete(messages).where(eq(messages.id, deleted.id));

    const { rows } = await db.execute(
      sql`SELECT message_id FROM message_sources`,
    );
    expect(rows).toEqual([{ message_id: kept.id }]);
  });
});
