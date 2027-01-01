import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { deleteDocument } from "@/features/knowledge";
import { getDb, getPool } from "@/shared/db/client";
import {
  chunks,
  conversations,
  documents,
  messages,
} from "@/shared/db/schema";

import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import type { Source } from "./check-answer";
import {
  findConversation,
  listConversations,
  listUnansweredQuestions,
  type Page,
} from "./conversation-history";
import { addQuestion, saveReply, startConversation } from "./conversations";

// What the admin reads about the conversations, against a real database.

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
});

afterEach(async () => {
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

const visitor = "0b7e6a52-5f0e-4a1f-9d55-3c1f2a9b8e10";
const unknownId = "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d";

type Outcome = "answered" | "not_found" | "error";

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));

async function addConversation(createdAt = at(0)): Promise<string> {
  const [{ id }] = await getDb()
    .insert(conversations)
    .values({ visitorId: visitor, createdAt })
    .returning({ id: conversations.id });
  return id;
}

async function addMessage(
  values: typeof messages.$inferInsert,
): Promise<string> {
  const [{ id }] = await getDb()
    .insert(messages)
    .values(values)
    .returning({ id: messages.id });
  return id;
}

const addUserMessage = (
  conversationId: string,
  content = "How do I start it?",
  createdAt = at(0),
  id: string = randomUUID(),
) =>
  addMessage({ id, conversationId, role: "user", content, createdAt });

const addReply = (
  conversationId: string,
  replyToId: string,
  outcome: Outcome = "answered",
  createdAt = at(0),
) =>
  addMessage({
    conversationId,
    replyToId,
    role: "assistant",
    content: `Reply: ${outcome}`,
    outcome,
    createdAt,
  });

/** A conversation with one question, and its reply if an outcome is given. */
async function addExchange(createdAt = at(0), outcome?: Outcome) {
  const conversationId = await addConversation(createdAt);
  const questionId = await addUserMessage(
    conversationId,
    "How do I start it?",
    createdAt,
  );
  if (outcome) await addReply(conversationId, questionId, outcome, createdAt);
  return { conversationId, questionId };
}

/** `count` conversations with one `not_found` question each. */
async function addUnanswered(count: number, timeOf: (n: number) => Date) {
  const added = [];
  for (let n = 0; n < count; n += 1) {
    added.push(await addExchange(timeOf(n), "not_found"));
  }
  return added;
}

const lists = [
  {
    name: "the conversation list",
    read: async (cursor?: unknown) => {
      const { items, nextCursor } = await listConversations(cursor);
      return { ids: items.map((item) => item.id), nextCursor };
    },
    idOf: (added: { conversationId: string }) => added.conversationId,
  },
  {
    name: "the unanswered list",
    read: async (cursor?: unknown) => {
      const { items, nextCursor } = await listUnansweredQuestions(cursor);
      return { ids: items.map((item) => item.questionId), nextCursor };
    },
    idOf: (added: { questionId: string }) => added.questionId,
  },
];

/** The ids of all pages that follow the cursor. */
async function readAll(
  read: (typeof lists)[number]["read"],
  cursor?: string,
): Promise<string[]> {
  const page = await read(cursor);
  return page.nextCursor
    ? [...page.ids, ...(await readAll(read, page.nextCursor))]
    : page.ids;
}

/** The SQL and the parameters of each statement that `run` sends. */
async function statementsOf(run: () => Promise<unknown>) {
  const query = vi.spyOn(getPool(), "query");
  await run();
  const statements = query.mock.calls.map((call) => {
    const [config, params] = call as unknown as [{ text: string }, unknown[]];
    return { text: config.text, params };
  });
  query.mockRestore();
  return statements;
}

describe("listConversations", () => {
  it("returns an empty page on an empty database", async () => {
    expect(await listConversations()).toStrictEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("returns the summary of a conversation, with no other field", async () => {
    const id = await addConversation(at(1));
    // Stored out of order: the earliest question is not the first row.
    const second = await addUserMessage(id, "And then?", at(20));
    const first = await addUserMessage(id, "How do I start it?", at(10));
    await addReply(id, first, "answered", at(30));
    await addReply(id, second, "not_found", at(31));

    expect(await listConversations()).toStrictEqual({
      items: [
        {
          id,
          firstQuestion: "How do I start it?",
          createdAt: at(1),
          questionCount: 2,
          hasNotFound: true,
        },
      ],
      nextCursor: null,
    });
  });

  it("takes the lower id as first question when the times are equal", async () => {
    const id = await addConversation();
    await addUserMessage(
      id,
      "higher",
      at(1),
      "00000000-0000-4000-8000-000000000002",
    );
    await addUserMessage(
      id,
      "lower",
      at(1),
      "00000000-0000-4000-8000-000000000001",
    );

    expect((await listConversations()).items[0].firstQuestion).toBe("lower");
  });

  it.each([
    ["no question has a reply", undefined],
    ["the reply is answered", "answered"],
    ["the reply is an error", "error"],
  ] as const)("has hasNotFound false when %s", async (_, outcome) => {
    await addExchange(at(0), outcome);

    expect((await listConversations()).items).toMatchObject([
      { questionCount: 1, hasNotFound: false },
    ]);
  });

  it("orders newest first by time, then by id", async () => {
    const ids = [
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000003",
    ];
    for (const [id, second] of [
      [ids[2], 1],
      [ids[0], 2],
      [ids[1], 2],
    ] as const) {
      await getDb()
        .insert(conversations)
        .values({ id, visitorId: visitor, createdAt: at(second) });
      // A later question does not move an old conversation up.
      await addUserMessage(id, "question", at(100 - second));
    }

    expect((await listConversations()).items.map((item) => item.id)).toEqual([
      ids[1],
      ids[0],
      ids[2],
    ]);
  });

  it("leaves out conversations without a question, and fills the page", async () => {
    const kept = [];
    for (let n = 0; n < 26; n += 1) {
      kept.push((await addExchange(at(n * 2))).conversationId);
      const empty = await addConversation(at(n * 2 + 1));
      // A reply alone is not a user message.
      await addMessage({
        conversationId: empty,
        role: "assistant",
        content: "orphan",
        outcome: "not_found",
      });
      await addConversation(at(n * 2 + 1));
    }

    const page = await listConversations();

    expect(page.items.map((item) => item.id)).toEqual(
      kept.slice(1).reverse(),
    );
    expect(
      (await listConversations(page.nextCursor)).items.map((item) => item.id),
    ).toEqual([kept[0]]);
  });

  it("limits the conversations before the join, and orders the result", async () => {
    await addExchange();

    const [{ text }] = await statementsOf(() => listConversations());

    expect(text).toMatch(
      /from \(select .* from "conversations" where .* order by .* limit \$\d+\) "page" inner join "messages" .* group by .* order by "page"\."created_at" desc, "page"\."id" desc$/,
    );
  });

  it("returns 25 conversations when each has many messages", async () => {
    for (let n = 0; n < 26; n += 1) {
      const { conversationId } = await addExchange(at(n), "answered");
      await addUserMessage(conversationId, "more", at(n + 100));
    }

    const page = await listConversations();

    expect(page.items).toHaveLength(25);
    expect(page.items.map((item) => item.questionCount)).toEqual(
      Array.from({ length: 25 }, () => 2),
    );
  });
});

describe("listUnansweredQuestions", () => {
  it("returns an empty page on an empty database", async () => {
    expect(await listUnansweredQuestions()).toStrictEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("returns the question of each not_found reply, without the reply", async () => {
    const { conversationId, questionId } = await addExchange(
      at(5),
      "not_found",
    );
    await addExchange(at(6), "answered");
    await addExchange(at(7), "error");
    await addExchange(at(8));

    expect(await listUnansweredQuestions()).toStrictEqual({
      items: [
        {
          questionId,
          question: "How do I start it?",
          createdAt: at(5),
          conversationId,
        },
      ],
      nextCursor: null,
    });
  });

  it("orders by the question, newest first, not by the reply", async () => {
    const conversationId = await addConversation();
    const older = await addUserMessage(conversationId, "older", at(1));
    const newer = await addUserMessage(conversationId, "newer", at(2));
    await addReply(conversationId, newer, "not_found", at(3));
    await addReply(conversationId, older, "not_found", at(4));

    const { items } = await listUnansweredQuestions();

    expect(items.map((item) => [item.question, item.createdAt])).toEqual([
      ["newer", at(2)],
      ["older", at(1)],
    ]);
  });

  it.each([
    ["the first", "not_found", "answered", "first"],
    ["the second", "answered", "not_found", "second"],
  ] as const)(
    "pairs %s reply with its question when both are stored before it",
    async (_, firstOutcome, secondOutcome, expected) => {
      const { conversationId, questionId } = await startConversation(
        visitor,
        "first",
      );
      const secondId = await addQuestion(conversationId, "second");
      for (const [replied, outcome] of [
        [questionId, firstOutcome],
        [secondId, secondOutcome],
      ] as const) {
        await saveReply({
          id: randomUUID(),
          questionId: replied,
          outcome,
          content: "reply",
          sources: [],
        });
      }

      const { items } = await listUnansweredQuestions();

      expect(items.map((item) => item.question)).toEqual([expected]);
    },
  );
});

describe.each(lists)("paging $name", ({ read, idOf }) => {
  it("has no cursor with 25 rows", async () => {
    await addUnanswered(25, at);

    const page = await read();

    expect(page.ids).toHaveLength(25);
    expect(page.nextCursor).toBeNull();
  });

  it("returns 25 rows and a cursor with 26, then the last one", async () => {
    const added = await addUnanswered(26, at);
    const newestFirst = added.map(idOf).reverse();

    const first = await read();
    const second = await read(first.nextCursor);

    expect(first.ids).toEqual(newestFirst.slice(0, 25));
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(second).toEqual({ ids: newestFirst.slice(25), nextCursor: null });
  });

  it("returns each row once when more than 25 share a time", async () => {
    const added = await addUnanswered(60, () => at(1));

    // Lower-case UUIDs sort as text in the order of the database.
    expect(await readAll(read)).toEqual(added.map(idOf).sort().reverse());
  });

  it("returns each earlier row once when rows are added between pages", async () => {
    const added = await addUnanswered(40, (n) => at(10 + Math.floor(n / 10)));
    const first = await read();

    // Newer than the cursor, at its time, and older than every row.
    const times = [at(100), at(11), at(1)];
    const later = [];
    for (const time of times) {
      later.push(...(await addUnanswered(5, () => time)));
    }
    const all = [...first.ids, ...(await readAll(read, first.nextCursor!))];

    const earlier = added.map(idOf);
    expect(all.filter((id) => earlier.includes(id)).sort()).toEqual(
      earlier.sort(),
    );
    expect(new Set(all).size).toBe(all.length);
    // The rows added behind the cursor are found, too.
    expect(all).toEqual(expect.arrayContaining(later.slice(-5).map(idOf)));
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["an array", ["a", "b"]],
    ["an array of cursors", [`1_${unknownId}`, `1_${unknownId}`]],
    ["a bad UUID", "1_not-a-uuid"],
    ["a non-numeric time", `soon_${unknownId}`],
    ["an out-of-range time", `99999999999999999999_${unknownId}`],
  ])("returns the first page for %s", async (_, cursor) => {
    await addUnanswered(26, at);

    expect(await read(cursor)).toEqual(await read());
  });

  it.each([
    ["the earliest", `0_${unknownId}`],
    ["the latest", `9999999999999_${unknownId}`],
  ])("accepts %s time of a cursor", async (_, cursor) => {
    await addUnanswered(1, at);

    await expect(read(cursor)).resolves.toMatchObject({ nextCursor: null });
  });

  it("orders and compares in one statement", async () => {
    await addUnanswered(26, at);
    const { nextCursor } = await read();

    const statements = await statementsOf(() => read(nextCursor));

    expect(statements).toHaveLength(1);
    expect(statements[0].text).toMatch(/\) < \(\$\d+, \$\d+\)/);
    expect(statements[0].text).toMatch(/order by .* desc, .* desc/);
  });
});

/** A ready document with one chunk. */
async function addDocument(name: string) {
  const [{ id }] = await getDb()
    .insert(documents)
    .values({ name, status: "ready" })
    .returning({ id: documents.id });
  const [{ id: chunkId }] = await getDb()
    .insert(chunks)
    .values({
      documentId: id,
      page: 1,
      position: 0,
      content: "text",
      embedding: Array.from({ length: 1536 }, () => 1),
    })
    .returning({ id: chunks.id });
  return { id, chunkId };
}

const source = (
  chunkId: string,
  citationNumber: number,
  documentName = "manual.pdf",
): Source => ({
  citationNumber,
  chunkId,
  documentName,
  page: citationNumber + 6,
  excerpt: `Excerpt ${citationNumber} of ${documentName}`,
  score: 0.8123456789,
});

const saved = (
  { citationNumber, documentName, page, excerpt, score }: Source,
  documentDeleted = false,
) => ({
  citationNumber,
  documentName,
  page,
  excerpt,
  score,
  documentDeleted,
});

async function answer(
  questionId: string,
  sources: Source[] = [],
  outcome: Outcome = "answered",
  content = "Press it [1].",
) {
  await saveReply({
    id: randomUUID(),
    questionId,
    outcome,
    content,
    sources,
  });
}

async function detail(id: string) {
  const result = await findConversation(id);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("findConversation", () => {
  it("returns the exchanges in question order, with their replies", async () => {
    const id = await addConversation(at(1));
    const [manual, guide] = [
      await addDocument("manual.pdf"),
      await addDocument("guide.pdf"),
    ];
    const third = await addUserMessage(id, "third", at(30));
    const first = await addUserMessage(id, "first", at(10));
    const second = await addUserMessage(id, "second", at(20));
    const cited = [
      source(guide.chunkId, 2, "guide.pdf"),
      source(manual.chunkId, 1),
    ];
    // Replies stored in another order than their questions.
    await answer(second, [], "error", "");
    await answer(first, cited);
    // Another conversation adds nothing.
    await answer((await addExchange()).questionId, [source(manual.chunkId, 1)]);

    expect(await detail(id)).toStrictEqual({
      id,
      createdAt: at(1),
      exchanges: [
        {
          questionId: first,
          question: "first",
          createdAt: at(10),
          reply: {
            outcome: "answered",
            content: "Press it [1].",
            sources: [saved(cited[1]), saved(cited[0])],
          },
        },
        {
          questionId: second,
          question: "second",
          createdAt: at(20),
          reply: { outcome: "error", content: "", sources: [] },
        },
        { questionId: third, question: "third", createdAt: at(30), reply: null },
      ],
    });
  });

  it("orders questions with equal times by id", async () => {
    const id = await addConversation();
    const ids = [
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000001",
    ];
    for (const questionId of ids) {
      await addUserMessage(id, "same", at(1), questionId);
    }

    const { exchanges } = await detail(id);

    expect(exchanges.map((exchange) => exchange.questionId)).toEqual([
      ids[1],
      ids[0],
    ]);
  });

  it("returns a conversation without a question with no exchange", async () => {
    const id = await addConversation(at(1));

    expect(await detail(id)).toStrictEqual({
      id,
      createdAt: at(1),
      exchanges: [],
    });
  });

  it("keeps the sources of a deleted document and flags them", async () => {
    const [removed, kept] = [
      await addDocument("removed.pdf"),
      await addDocument("kept.pdf"),
    ];
    const { conversationId, questionId } = await startConversation(
      visitor,
      "How?",
    );
    const cited = [
      source(removed.chunkId, 1, "removed.pdf"),
      source(kept.chunkId, 2, "kept.pdf"),
    ];
    await answer(questionId, cited);

    await deleteDocument(removed.id);

    const { exchanges } = await detail(conversationId);
    expect(exchanges[0].reply?.sources).toStrictEqual([
      saved(cited[0], true),
      saved(cited[1]),
    ]);
  });

  it.each([
    unknownId,
    "not-a-uuid",
    "",
    "1' OR '1'='1",
  ])("returns NOT_FOUND for %j", async (id) => {
    await addExchange();

    expect(await findConversation(id)).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: expect.any(String) },
    });
  });
});

describe("the statements", () => {
  const readers: [string, () => Promise<Page<unknown>>][] = [
    ["the conversation list", () => listConversations()],
    ["the unanswered list", () => listUnansweredQuestions()],
  ];

  it.each(readers)("of %s are one for 1 row and for 25", async (_, read) => {
    await addUnanswered(1, at);
    expect(await statementsOf(read)).toHaveLength(1);

    await addUnanswered(24, at);
    expect((await read()).items).toHaveLength(25);
    expect(await statementsOf(read)).toHaveLength(1);
  });

  it("of the detail are two, whatever the number of messages and sources", async () => {
    const { conversationId, questionId } = await addExchange();
    expect(await statementsOf(() => detail(conversationId))).toHaveLength(2);

    const { chunkId } = await addDocument("manual.pdf");
    await answer(questionId, [source(chunkId, 1), source(chunkId, 2)]);
    for (let n = 1; n < 10; n += 1) {
      await answer(await addQuestion(conversationId, "more"), [
        source(chunkId, 1),
        source(chunkId, 2),
      ]);
    }

    expect(await statementsOf(() => detail(conversationId))).toHaveLength(2);
  });

  it("have only ids, times, limits and fixed values as parameters", async () => {
    const { conversationId } = await addExchange(at(1), "not_found");
    await addUnanswered(25, (n) => at(n + 2));
    const { nextCursor } = await listConversations();

    const statements = await statementsOf(async () => {
      await listConversations(nextCursor);
      await listUnansweredQuestions(nextCursor);
      await detail(conversationId);
    });

    const fixed = ["user", "not_found", 26];
    const isIdOrTime = (value: unknown) =>
      /^[0-9a-f-]{36}$|^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(String(value));
    const params = statements.flatMap((statement) => statement.params);
    expect(params.length).toBeGreaterThan(0);
    expect(
      params.filter(
        (value) => !isIdOrTime(value) && !fixed.includes(value as string),
      ),
    ).toEqual([]);
  });
});

describe("the reads", () => {
  it("log nothing", async () => {
    const { conversationId } = await addExchange(at(0), "not_found");
    const writes = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, "write"),
    );
    const consoleSpies = (
      ["log", "info", "warn", "error", "debug"] as const
    ).map((method) => vi.spyOn(console, method));

    await listConversations();
    await listUnansweredQuestions("bad");
    await detail(conversationId);
    await findConversation("bad");

    for (const spy of [...writes, ...consoleSpies]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
