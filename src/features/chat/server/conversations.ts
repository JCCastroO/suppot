// The rows of conversations: the questions, the replies and their sources. A
// database failure is thrown, and it holds the query's parameters: only the
// logger may print it.

import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";

import { getDb } from "@/shared/db/client";
import {
  chunks,
  conversations,
  documents,
  messages,
  messageSources,
} from "@/shared/db/schema";

import type { Exchange } from "./answer-prompt";
import type { CheckedAnswer, Source } from "./check-answer";

export type Reply = {
  /** Chosen by the caller, which sends it before the reply exists. */
  id: string;
  questionId: string;
  outcome: CheckedAnswer["outcome"] | "error";
  content: string;
  sources: Source[];
};

type Transaction = Parameters<
  Parameters<ReturnType<typeof getDb>["transaction"]>[0]
>[0];

async function insertQuestion(
  db: ReturnType<typeof getDb> | Transaction,
  conversationId: string,
  question: string,
): Promise<string> {
  const [{ id }] = await db
    .insert(messages)
    .values({ conversationId, role: "user", content: question })
    .returning({ id: messages.id });
  return id;
}

/** A new conversation of the visitor, with its first question, or nothing. */
export async function startConversation(
  visitorId: string,
  question: string,
): Promise<{ conversationId: string; questionId: string }> {
  return getDb().transaction(async (tx) => {
    const [{ id: conversationId }] = await tx
      .insert(conversations)
      .values({ visitorId })
      .returning({ id: conversations.id });
    const questionId = await insertQuestion(tx, conversationId, question);

    return { conversationId, questionId };
  });
}

/**
 * Deletes the conversations created before the cutoff, and returns how many.
 * Their messages and sources go with them, by the foreign keys.
 */
export async function deleteConversationsBefore(cutoff: Date): Promise<number> {
  const { rowCount } = await getDb()
    .delete(conversations)
    .where(lt(conversations.createdAt, cutoff));
  return rowCount ?? 0;
}

/**
 * Whether the conversation exists and is the visitor's. Another visitor's
 * conversation is the same as one that does not exist.
 */
export async function ownsConversation(
  conversationId: string,
  visitorId: string,
): Promise<boolean> {
  // The database rejects a comparison with text that is not a UUID.
  if (!z.uuid().safeParse(conversationId).success) return false;

  const owned = await getDb()
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        eq(conversations.visitorId, visitorId),
      ),
    );
  return owned.length > 0;
}

/**
 * Returns the id of the new question. The caller has checked that the
 * conversation is the visitor's.
 */
export async function addQuestion(
  conversationId: string,
  question: string,
): Promise<string> {
  return insertQuestion(getDb(), conversationId, question);
}

/**
 * The last `limit` exchanges that came before a question in its conversation,
 * the oldest first. Only a question with an `answered` or `not_found` reply
 * counts. The time and id of the question give the order, never the reply's.
 * The caller has checked that the conversation is the visitor's.
 */
export async function findExchanges(
  questionId: string,
  limit: number,
): Promise<Exchange[]> {
  const current = alias(messages, "current_question");
  const question = alias(messages, "question");
  const reply = alias(messages, "reply");

  const newestFirst = await getDb()
    .select({ question: question.content, answer: reply.content })
    .from(current)
    .innerJoin(
      question,
      and(
        eq(question.conversationId, current.conversationId),
        sql`(${question.createdAt}, ${question.id}) < (${current.createdAt}, ${current.id})`,
      ),
    )
    .innerJoin(
      reply,
      and(
        eq(reply.replyToId, question.id),
        inArray(reply.outcome, ["answered", "not_found"]),
      ),
    )
    .where(eq(current.id, questionId))
    .orderBy(desc(question.createdAt), desc(question.id))
    .limit(limit);

  return newestFirst.reverse();
}

/**
 * The cited chunks that still exist. Their documents stay locked, so that no
 * delete removes a chunk before the sources are saved. The lock is on the
 * documents, where a delete starts: on the chunks it could deadlock with one.
 */
async function lockCitedChunks(
  tx: Transaction,
  sources: Source[],
): Promise<Set<string>> {
  const found = await tx
    .select({ id: chunks.id })
    .from(chunks)
    .innerJoin(documents, eq(chunks.documentId, documents.id))
    .where(
      inArray(
        chunks.id,
        sources.map(({ chunkId }) => chunkId),
      ),
    )
    .for("key share", { of: documents });

  return new Set(found.map(({ id }) => id));
}

/**
 * Saves the reply of a question and its sources, or nothing. A source whose
 * document was deleted meanwhile is saved without its chunk id. A second reply
 * to a question is refused by the database.
 */
export async function saveReply({
  id,
  questionId,
  outcome,
  content,
  sources,
}: Reply): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [question] = await tx
      .select({ conversationId: messages.conversationId })
      .from(messages)
      .where(and(eq(messages.id, questionId), eq(messages.role, "user")));
    if (!question) throw new Error("The reply has no question.");

    const existing =
      sources.length > 0
        ? await lockCitedChunks(tx, sources)
        : new Set<string>();

    await tx.insert(messages).values({
      id,
      conversationId: question.conversationId,
      replyToId: questionId,
      role: "assistant",
      content,
      outcome,
    });

    if (sources.length === 0) return;

    await tx.insert(messageSources).values(
      sources.map((source) => ({
        ...source,
        messageId: id,
        chunkId: existing.has(source.chunkId) ? source.chunkId : null,
      })),
    );
  });
}
