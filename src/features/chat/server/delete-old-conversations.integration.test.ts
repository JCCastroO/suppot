import { asc, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getDb } from "@/shared/db/client";
import {
  conversations,
  messages,
  messageSources,
  usageDaily,
} from "@/shared/db/schema";
import { logger } from "@/shared/lib/logger";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import {
  deleteOldConversations,
  deleteOldConversationsAt,
} from "./delete-old-conversations";

// The deletion of old conversations (ADR 0028), against a real database.

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await getDb().delete(conversations);
  await getDb().delete(usageDaily);
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

const now = new Date("2027-06-01T12:00:00.000Z");
const day = 24 * 60 * 60 * 1000;
/** 90 days of 24 hours before `now`. */
const limit = now.getTime() - 90 * day;
const visitor = "0b7e6a52-5f0e-4a1f-9d55-3c1f2a9b8e10";

/** A conversation with a question, its reply and a source copy. */
async function addConversation(createdAt: Date): Promise<string> {
  const [{ id: conversationId }] = await getDb()
    .insert(conversations)
    .values({ visitorId: visitor, createdAt })
    .returning({ id: conversations.id });
  const [question] = await getDb()
    .insert(messages)
    .values({ conversationId, role: "user", content: "How do I start it?" })
    .returning({ id: messages.id });
  const [reply] = await getDb()
    .insert(messages)
    .values({
      conversationId,
      role: "assistant",
      content: "Press it [1].",
      outcome: "answered",
      replyToId: question.id,
    })
    .returning({ id: messages.id });
  await getDb().insert(messageSources).values({
    messageId: reply.id,
    citationNumber: 1,
    documentName: "manual.pdf",
    page: 7,
    excerpt: "Press the green button.",
    score: 0.8,
  });
  return conversationId;
}

/** The conversations that still have rows, by the table they are in. */
async function stored() {
  const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort();
  const bySource = await getDb()
    .select({ id: messages.conversationId })
    .from(messageSources)
    .innerJoin(messages, eq(messages.id, messageSources.messageId));

  return {
    conversations: ids(
      await getDb().select({ id: conversations.id }).from(conversations),
    ),
    messages: ids(
      await getDb()
        .select({ id: messages.conversationId })
        .from(messages),
    ),
    sources: ids(bySource),
  };
}

const usageRows = () =>
  getDb()
    .select()
    .from(usageDaily)
    .orderBy(asc(usageDaily.date), asc(usageDaily.subject));

const quietLog = () => vi.spyOn(logger, "info").mockImplementation(() => {});

describe("deleting old conversations", () => {
  it("deletes those older than 90 days, with messages and sources", async () => {
    quietLog();
    await addConversation(new Date(limit - day));
    await addConversation(new Date(limit - 1));
    const atLimit = await addConversation(new Date(limit));
    const newer = await addConversation(new Date(limit + 1));
    const kept = [atLimit, newer].sort();

    await expect(deleteOldConversationsAt(now)).resolves.toBe(2);

    expect(await stored()).toEqual({
      conversations: kept,
      messages: [...kept, ...kept].sort(),
      sources: kept,
    });
  });

  it("leaves the recorded usage, and so the monthly cap, as it was", async () => {
    quietLog();
    await addConversation(new Date(limit - day));
    await getDb()
      .insert(usageDaily)
      .values([
        { date: "2027-03-01", subject: "global", costMicros: 1234 },
        { date: "2027-06-01", subject: "global", costMicros: 5678 },
        { date: "2027-03-01", subject: `visitor:${visitor}`, questions: 3 },
      ]);
    const before = await usageRows();

    await expect(deleteOldConversationsAt(now)).resolves.toBe(1);

    expect(await usageRows()).toEqual(before);
  });

  it("logs only the count, also when a second run finds nothing", async () => {
    const info = quietLog();
    await addConversation(new Date(limit - day));

    await expect(deleteOldConversationsAt(now)).resolves.toBe(1);
    await expect(deleteOldConversationsAt(now)).resolves.toBe(0);

    expect(info.mock.calls).toEqual([
      [{ deletedConversations: 1 }, "Old conversations deleted"],
      [{ deletedConversations: 0 }, "Old conversations deleted"],
    ]);
  });

  it("counts the 90 days from the current time", async () => {
    quietLog();
    await addConversation(new Date(Date.now() - 91 * day));
    const recent = await addConversation(new Date(Date.now() - 89 * day));

    await expect(deleteOldConversations()).resolves.toBe(1);

    expect((await stored()).conversations).toEqual([recent]);
  });
});
