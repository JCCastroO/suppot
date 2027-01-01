// What the admin reads about the stored conversations (spec 12). Replies are
// paired with their questions by reply_to_id, never by time (ADR 0021). A
// database failure is thrown, and nothing is logged here.
//
// These functions do not check the session: the page that calls them must
// (ADR 0001, ADR 0017).

import { and, asc, desc, eq, exists, sql } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";

import { getDb } from "@/shared/db/client";
import { conversations, messages, messageSources } from "@/shared/db/schema";
import { err, ok, type Result } from "@/shared/lib/result";

import {
  encodeCursor,
  pageSize,
  parseCursor,
  type PageCursor,
} from "./page-cursor";

export type Page<T> = {
  items: T[];
  /** Null on the last page. */
  nextCursor: string | null;
};

export type ConversationSummary = {
  id: string;
  firstQuestion: string;
  createdAt: Date;
  questionCount: number;
  hasNotFound: boolean;
};

export type UnansweredQuestion = {
  questionId: string;
  question: string;
  createdAt: Date;
  conversationId: string;
};

export type SavedSource = {
  citationNumber: number;
  documentName: string;
  page: number;
  excerpt: string;
  score: number;
  documentDeleted: boolean;
};

export type ConversationReply = {
  outcome: NonNullable<(typeof messages.$inferSelect)["outcome"]>;
  content: string;
  sources: SavedSource[];
};

export type ConversationExchange = {
  questionId: string;
  question: string;
  createdAt: Date;
  reply: ConversationReply | null;
};

export type ConversationDetail = {
  id: string;
  createdAt: Date;
  exchanges: ConversationExchange[];
};

/** The rows that follow the cursor, newest first. */
function after(
  createdAt: AnyPgColumn,
  id: AnyPgColumn,
  cursor: PageCursor | undefined,
) {
  if (!cursor) return undefined;

  const time = sql.param(cursor.createdAt, createdAt);
  return sql`(${createdAt}, ${id}) < (${time}, ${cursor.id})`;
}

/**
 * A page of the rows of a query that read one more than a page: that row only
 * says that a next page exists.
 */
function toPage<T>(rows: T[], cursorOf: (row: T) => PageCursor): Page<T> {
  const items = rows.slice(0, pageSize);
  const nextCursor =
    rows.length > pageSize ? encodeCursor(cursorOf(items[pageSize - 1])) : null;

  return { items, nextCursor };
}

/** The conversations that have a question, newest first. */
export async function listConversations(
  cursor?: unknown,
): Promise<Page<ConversationSummary>> {
  const db = getDb();
  const question = db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversations.id),
        eq(messages.role, "user"),
      ),
    );
  // The limit counts conversations, so it comes before the join with messages.
  const page = db
    .select({ id: conversations.id, createdAt: conversations.createdAt })
    .from(conversations)
    .where(
      and(
        exists(question),
        after(conversations.createdAt, conversations.id, parseCursor(cursor)),
      ),
    )
    .orderBy(desc(conversations.createdAt), desc(conversations.id))
    .limit(pageSize + 1)
    .as("page");

  const rows = await db
    .select({
      id: page.id,
      firstQuestion: sql<string>`(array_agg(${messages.content} order by ${messages.createdAt}, ${messages.id}) filter (where ${eq(messages.role, "user")}))[1]`,
      createdAt: page.createdAt,
      questionCount:
        sql`count(*) filter (where ${eq(messages.role, "user")})`.mapWith(
          Number,
        ),
      // Null when no message has an outcome.
      hasNotFound: sql<boolean>`coalesce(bool_or(${eq(messages.outcome, "not_found")}), false)`,
    })
    .from(page)
    .innerJoin(messages, eq(messages.conversationId, page.id))
    .groupBy(page.id, page.createdAt)
    .orderBy(desc(page.createdAt), desc(page.id));

  return toPage(rows, ({ createdAt, id }) => ({ createdAt, id }));
}

/**
 * The questions whose reply is `not_found`, newest first. The time and id of
 * the question give the order and the cursor, never the reply's.
 */
export async function listUnansweredQuestions(
  cursor?: unknown,
): Promise<Page<UnansweredQuestion>> {
  const question = alias(messages, "question");
  const reply = alias(messages, "reply");

  const rows = await getDb()
    .select({
      questionId: question.id,
      question: question.content,
      createdAt: question.createdAt,
      conversationId: question.conversationId,
    })
    .from(reply)
    .innerJoin(question, eq(reply.replyToId, question.id))
    .where(
      and(
        eq(reply.outcome, "not_found"),
        after(question.createdAt, question.id, parseCursor(cursor)),
      ),
    )
    .orderBy(desc(question.createdAt), desc(question.id))
    .limit(pageSize + 1);

  return toPage(rows, ({ createdAt, questionId }) => ({
    createdAt,
    id: questionId,
  }));
}

/** The sources of all replies of a conversation, by reply, in citation order. */
async function findSources(
  conversationId: string,
): Promise<Map<string, SavedSource[]>> {
  const rows = await getDb()
    .select({
      replyId: messageSources.messageId,
      citationNumber: messageSources.citationNumber,
      documentName: messageSources.documentName,
      page: messageSources.page,
      excerpt: messageSources.excerpt,
      score: messageSources.score,
      // Chunks are removed only with their document, so a source without its
      // chunk is one whose document was deleted.
      documentDeleted: sql<boolean>`${messageSources.chunkId} is null`,
    })
    .from(messageSources)
    .innerJoin(messages, eq(messageSources.messageId, messages.id))
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messageSources.citationNumber));

  const byReply = new Map<string, SavedSource[]>();
  for (const { replyId, ...source } of rows) {
    const sources = byReply.get(replyId);
    if (sources) sources.push(source);
    else byReply.set(replyId, [source]);
  }
  return byReply;
}

/** A conversation with its questions, their replies and the saved sources. */
export async function findConversation(
  id: string,
): Promise<Result<ConversationDetail, "NOT_FOUND">> {
  const notFound = () => err("NOT_FOUND", "The conversation was not found.");
  // The database rejects a comparison with text that is not a UUID.
  if (!z.uuid().safeParse(id).success) return notFound();

  const question = alias(messages, "question");
  const reply = alias(messages, "reply");
  const rows = await getDb()
    .select({
      id: conversations.id,
      createdAt: conversations.createdAt,
      questionId: question.id,
      question: question.content,
      askedAt: question.createdAt,
      replyId: reply.id,
      outcome: reply.outcome,
      content: reply.content,
    })
    .from(conversations)
    .leftJoin(
      question,
      and(
        eq(question.conversationId, conversations.id),
        eq(question.role, "user"),
      ),
    )
    .leftJoin(reply, eq(reply.replyToId, question.id))
    .where(eq(conversations.id, id))
    .orderBy(asc(question.createdAt), asc(question.id));
  if (rows.length === 0) return notFound();

  // After the replies: a reply is saved together with its sources.
  const sources = await findSources(id);

  return ok({
    id: rows[0].id,
    createdAt: rows[0].createdAt,
    exchanges: rows.flatMap((row) => {
      // A conversation without a question is one row with nulls.
      if (row.questionId === null) return [];

      return {
        questionId: row.questionId,
        question: row.question!,
        createdAt: row.askedAt!,
        reply:
          row.replyId === null
            ? null
            : {
                // Every reply is saved with an outcome.
                outcome: row.outcome!,
                content: row.content!,
                sources: sources.get(row.replyId) ?? [],
              },
      };
    }),
  });
}
