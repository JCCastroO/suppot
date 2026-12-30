// The database schema (ADR 0011). drizzle-kit loads this file outside Next.js,
// so it imports neither "server-only" nor "@/*".
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  date,
  doublePrecision,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();

// Precision 3 is the milliseconds of a Date, so a value read back still equals
// its row.
const timestampColumn = (name: string) =>
  timestamp(name, { precision: 3, withTimezone: true }).notNull().defaultNow();

const counter = (name: string) => integer(name).notNull().default(0);

export const documentStatus = pgEnum("document_status", [
  "processing",
  "ready",
  "failed",
]);

export const messageRole = pgEnum("message_role", ["user", "assistant"]);

export const messageOutcome = pgEnum("message_outcome", [
  "answered",
  "not_found",
  "error",
]);

export const documents = pgTable(
  "documents",
  {
    id: id(),
    name: text("name").notNull(),
    status: documentStatus("status").notNull(),
    pageCount: integer("page_count"),
    errorCode: text("error_code"),
    createdAt: timestampColumn("created_at"),
    updatedAt: timestampColumn("updated_at").$onUpdate(() => sql`now()`),
  },
  (table) => [
    // One document at a time (ADR 0003). Ingestion recognises this name. The
    // value is literal SQL, because an index cannot have parameters.
    uniqueIndex("documents_one_processing")
      .on(table.status)
      .where(sql`${table.status} = 'processing'`),
  ],
);

export const chunks = pgTable(
  "chunks",
  {
    id: id(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    page: integer("page").notNull(),
    position: integer("position").notNull(),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: 1536 }).notNull(),
  },
  (table) => [unique().on(table.documentId, table.position)],
);

export const conversations = pgTable(
  "conversations",
  {
    id: id(),
    // The random id of the visitor's cookie, supplied by the app.
    visitorId: uuid("visitor_id").notNull(),
    createdAt: timestampColumn("created_at"),
  },
  (table) => [index().on(table.createdAt)],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRole("role").notNull(),
    content: text("content").notNull(),
    outcome: messageOutcome("outcome"),
    createdAt: timestampColumn("created_at"),
    // The question that a reply answers, null on a question (ADR 0021). Unique:
    // a question has at most one reply.
    replyToId: uuid("reply_to_id")
      .references((): AnyPgColumn => messages.id, { onDelete: "cascade" })
      .unique(),
  },
  (table) => [
    index().on(table.conversationId),
    index().on(table.outcome, table.createdAt),
  ],
);

export const messageSources = pgTable(
  "message_sources",
  {
    id: id(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    chunkId: uuid("chunk_id").references(() => chunks.id, {
      onDelete: "set null",
    }),
    citationNumber: integer("citation_number").notNull(),
    // Copies, so that old conversations stay accurate after a document is
    // deleted.
    documentName: text("document_name").notNull(),
    page: integer("page").notNull(),
    excerpt: text("excerpt").notNull(),
    score: doublePrecision("score").notNull(),
  },
  (table) => [
    unique().on(table.messageId, table.citationNumber),
    // Without it, each deleted chunk scans the whole table to set null.
    index().on(table.chunkId),
  ],
);

export const usageDaily = pgTable(
  "usage_daily",
  {
    // The UTC day, computed by the app.
    date: date("date", { mode: "string" }).notNull(),
    subject: text("subject").notNull(),
    questions: counter("questions"),
    inputTokens: counter("input_tokens"),
    outputTokens: counter("output_tokens"),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.date, table.subject] })],
);
