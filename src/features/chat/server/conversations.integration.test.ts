import { asc, eq } from "drizzle-orm";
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

import { deleteDocument } from "@/features/knowledge";
import { getDb } from "@/shared/db/client";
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
import type { Source } from "./check-answer";
import {
  addQuestion,
  findExchanges,
  saveReply,
  startConversation,
} from "./conversations";

// The stored conversations against a real database.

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
const otherVisitor = "5a1c9e3d-7b42-4f08-a6d1-92e4c0b7f315";
const unknownId = "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d";
const replyId = "c2b8a4f0-1d63-4e97-b5a2-8f0c6d39e714";

const notFound = {
  ok: false,
  error: { code: "NOT_FOUND", message: expect.any(String) },
};

const storedConversations = () => getDb().select().from(conversations);
const storedMessages = () =>
  getDb().select().from(messages).orderBy(asc(messages.createdAt));
const storedSources = () =>
  getDb()
    .select()
    .from(messageSources)
    .orderBy(asc(messageSources.citationNumber));

/** A ready document with `count` chunks, the ids in position order. */
async function addDocument(name = "manual.pdf", count = 1) {
  const [{ id }] = await getDb()
    .insert(documents)
    .values({ name, status: "ready" })
    .returning({ id: documents.id });
  const added = await getDb()
    .insert(chunks)
    .values(
      Array.from({ length: count }, (_, position) => ({
        documentId: id,
        page: position + 1,
        position,
        content: `${name} chunk ${position}`,
        embedding: Array.from({ length: 1536 }, () => 1),
      })),
    )
    .returning({ id: chunks.id });
  return { id, chunkIds: added.map((chunk) => chunk.id) };
}

const source = (chunkId: string, citationNumber = 1): Source => ({
  citationNumber,
  chunkId,
  documentName: "manual.pdf",
  page: 7,
  // Longer than a preview would be: the whole text is kept.
  excerpt: `Press the green button.\n${"Then wait. ".repeat(300)}`,
  score: 0.8123456789,
});

const reply = (questionId: string, sources: Source[] = [], id = replyId) => ({
  id,
  questionId,
  outcome: "answered" as const,
  content: "Press it [1].",
  sources,
});

const ask = (question = "How do I start it?") =>
  startConversation(visitor, question);

describe("startConversation", () => {
  it("saves the conversation and its first question", async () => {
    const { conversationId, questionId } = await ask();

    expect(await storedConversations()).toEqual([
      expect.objectContaining({ id: conversationId, visitorId: visitor }),
    ]);
    expect(await storedMessages()).toEqual([
      expect.objectContaining({
        id: questionId,
        conversationId,
        role: "user",
        content: "How do I start it?",
        outcome: null,
        replyToId: null,
      }),
    ]);
  });

  it("saves no conversation when the question fails", async () => {
    // PostgreSQL text cannot hold a NUL character.
    await expect(ask("a\u0000")).rejects.toMatchObject({
      cause: { code: "22021" },
    });

    expect(await storedConversations()).toEqual([]);
    expect(await storedMessages()).toEqual([]);
  });
});

describe("addQuestion", () => {
  it("adds a question to the visitor's conversation", async () => {
    const { conversationId } = await ask();

    const result = await addQuestion(conversationId, visitor, "And then?");

    const [, added] = await storedMessages();
    expect(result).toEqual({ ok: true, value: added.id });
    expect(added).toMatchObject({
      conversationId,
      role: "user",
      content: "And then?",
      outcome: null,
      replyToId: null,
    });
  });

  it.each([
    ["another visitor", undefined, otherVisitor],
    ["an unknown id", unknownId, visitor],
    ["an id that is no UUID", "not-a-uuid", visitor],
  ])("returns NOT_FOUND and writes nothing for %s", async (_, id, asker) => {
    const { conversationId } = await ask();
    const before = await storedMessages();

    expect(await addQuestion(id ?? conversationId, asker, "And then?")).toEqual(
      notFound,
    );

    expect(await storedMessages()).toEqual(before);
    expect(await storedConversations()).toHaveLength(1);
  });

  it("gives the same result for another visitor's id and an unknown one", async () => {
    const { conversationId } = await ask();

    expect(await addQuestion(conversationId, otherVisitor, "Mine?")).toEqual(
      await addQuestion(unknownId, otherVisitor, "Mine?"),
    );
  });
});

describe("saveReply", () => {
  it("saves the reply with the given id, linked to its question", async () => {
    const { conversationId, questionId } = await ask();

    await saveReply(reply(questionId));

    const [, saved] = await storedMessages();
    expect(saved).toMatchObject({
      id: replyId,
      conversationId,
      replyToId: questionId,
      role: "assistant",
      content: "Press it [1].",
      outcome: "answered",
    });
  });

  it.each([
    ["not_found", "I couldn't find this."],
    ["error", ""],
  ] as const)("saves a %s reply without sources", async (outcome, content) => {
    const { questionId } = await ask();

    await saveReply({ ...reply(questionId), outcome, content });

    const [, saved] = await storedMessages();
    expect(saved).toMatchObject({ replyToId: questionId, outcome, content });
    expect(await storedSources()).toEqual([]);
  });

  it("links each reply to its question, whatever the order of the saves", async () => {
    const { conversationId, questionId } = await ask();
    const second = await addQuestion(conversationId, visitor, "Stop. Why?");
    if (!second.ok) throw new Error(second.error.code);

    await saveReply(reply(second.value, [], unknownId));
    await saveReply(reply(questionId));

    const stored = await storedMessages();
    expect(
      Object.fromEntries(stored.map((row) => [row.id, row.replyToId])),
    ).toMatchObject({ [unknownId]: second.value, [replyId]: questionId });
  });

  it("is refused by the database for a second reply to a question", async () => {
    const { chunkIds } = await addDocument();
    const { questionId } = await ask();
    await saveReply(reply(questionId));

    await expect(
      saveReply(reply(questionId, [source(chunkIds[0])], unknownId)),
    ).rejects.toMatchObject({
      cause: { code: "23505", constraint: "messages_reply_to_id_unique" },
    });

    expect(await storedMessages()).toHaveLength(2);
    expect(await storedSources()).toEqual([]);
  });

  it.each(["unknown", "a reply"])(
    "writes nothing when the question id is %s",
    async (kind) => {
      const { questionId } = await ask();
      await saveReply(reply(questionId));

      await expect(
        saveReply(
          reply(kind === "unknown" ? unknownId : replyId, [], unknownId),
        ),
      ).rejects.toThrow("no question");

      expect(await storedMessages()).toHaveLength(2);
    },
  );

  it("keeps every field of each source", async () => {
    const { chunkIds } = await addDocument("manual.pdf", 2);
    const { questionId } = await ask();
    const sources = [
      source(chunkIds[0], 1),
      { ...source(chunkIds[1], 3), documentName: "other.pdf", score: 0.5 },
    ];

    await saveReply(reply(questionId, sources));

    expect(await storedSources()).toEqual(
      sources.map((saved) => ({
        ...saved,
        id: expect.any(String),
        messageId: replyId,
      })),
    );
  });

  it("leaves no reply when a source fails", async () => {
    const { chunkIds } = await addDocument();
    const { questionId } = await ask();

    // Two sources with one citation number: the second breaks a constraint.
    await expect(
      saveReply(
        reply(questionId, [source(chunkIds[0]), source(chunkIds[0])]),
      ),
    ).rejects.toMatchObject({
      cause: {
        code: "23505",
        constraint: "message_sources_message_id_citation_number_unique",
      },
    });

    expect(await storedMessages()).toHaveLength(1);
    expect(await storedSources()).toEqual([]);
  });
});

describe("findExchanges", () => {
  /** Questions of one time are ordered by their id, so each gets its own. */
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));

  async function converse(asker = visitor) {
    const [{ id }] = await getDb()
      .insert(conversations)
      .values({ visitorId: asker })
      .returning({ id: conversations.id });
    return id;
  }

  async function asked(
    conversationId: string,
    content: string,
    second: number,
    id?: string,
  ) {
    const [row] = await getDb()
      .insert(messages)
      .values({
        id,
        conversationId,
        role: "user",
        content,
        createdAt: at(second),
      })
      .returning({ id: messages.id });
    return row.id;
  }

  const replied = (
    questionId: string,
    content: string,
    outcome: "answered" | "not_found" | "error" = "answered",
  ) =>
    saveReply({
      id: crypto.randomUUID(),
      questionId,
      outcome,
      content,
      sources: [],
    });

  /** An exchange with the question `q<n>` and the answer `a<n>`. */
  async function exchange(conversationId: string, n: number) {
    await replied(await asked(conversationId, `q${n}`, n), `a${n}`);
  }

  const pair = (n: number) => ({ question: `q${n}`, answer: `a${n}` });

  it("gives nothing for the first question, which has no reply yet", async () => {
    const id = await converse();

    expect(await findExchanges(await asked(id, "q1", 1), 3)).toEqual([]);
  });

  it("gives the last ones up to the limit, the oldest first", async () => {
    const id = await converse();
    for (const n of [1, 2, 3, 4]) await exchange(id, n);
    const current = await asked(id, "now", 9);

    expect(await findExchanges(current, 3)).toEqual([2, 3, 4].map(pair));
  });

  it("gives only exchanges that were answered or not found", async () => {
    const id = await converse();
    await exchange(id, 1);
    await replied(await asked(id, "q2", 2), "a2", "not_found");
    await replied(await asked(id, "failed or stopped", 3), "", "error");
    await asked(id, "without a reply", 4);
    const current = await asked(id, "now", 5);

    expect(await findExchanges(current, 3)).toEqual([1, 2].map(pair));
  });

  it("pairs each question with its own reply, saved in any order", async () => {
    const id = await converse();
    const first = await asked(id, "q1", 1);
    const second = await asked(id, "q2", 2);
    await replied(second, "a2");
    await replied(first, "a1");
    const current = await asked(id, "now", 3);

    expect(await findExchanges(current, 3)).toEqual([1, 2].map(pair));
  });

  it("orders questions of the same time by their id", async () => {
    const id = await converse();
    const low = "00000000-0000-4000-8000-000000000001";
    const high = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    await replied(await asked(id, "q1", 1, low), "a1");
    await replied(await asked(id, "q2", 1, high), "a2");
    const current = await asked(id, "now", 2);

    expect(await findExchanges(current, 3)).toEqual([1, 2].map(pair));
  });

  it("splits the questions of the current one's time by their id", async () => {
    const id = await converse();
    const low = "00000000-0000-4000-8000-000000000001";
    const middle = "88888888-8888-4888-8888-888888888888";
    const high = "ffffffff-ffff-4fff-bfff-ffffffffffff";
    await replied(await asked(id, "q1", 1, low), "a1");
    const current = await asked(id, "now", 1, middle);
    await replied(await asked(id, "q2", 1, high), "a2");

    expect(await findExchanges(current, 3)).toEqual([pair(1)]);
  });

  it("gives no question that was asked after the current one", async () => {
    const id = await converse();
    await exchange(id, 1);
    const current = await asked(id, "now", 2);
    await exchange(id, 3);

    expect(await findExchanges(current, 3)).toEqual([pair(1)]);
  });

  it("gives nothing of another conversation", async () => {
    const id = await converse();
    await exchange(await converse(), 1);
    await exchange(await converse(otherVisitor), 2);
    const current = await asked(id, "now", 9);

    expect(await findExchanges(current, 3)).toEqual([]);
    expect(
      await getDb()
        .select()
        .from(messages)
        .where(eq(messages.conversationId, id)),
    ).toHaveLength(1);
  });
});

describe("a document deleted while the answer was written", () => {
  it("leaves its sources their copy and no chunk id", async () => {
    const gone = await addDocument("gone.pdf", 2);
    const kept = await addDocument("kept.pdf");
    const { questionId } = await ask();
    const sources = [
      source(gone.chunkIds[0], 1),
      source(kept.chunkIds[0], 2),
      source(gone.chunkIds[1], 3),
    ];
    await deleteDocument(gone.id);

    await saveReply(reply(questionId, sources));

    expect(await storedMessages()).toHaveLength(2);
    expect(await storedSources()).toEqual(
      sources.map((saved) =>
        expect.objectContaining({
          ...saved,
          chunkId: saved.citationNumber === 2 ? kept.chunkIds[0] : null,
        }),
      ),
    );
  });

  // Each order holds the first of the two in the middle of its transaction, so
  // that the other one runs into it.
  async function withBlocker(run: (blocker: Client) => Promise<void>) {
    const blocker = new Client({ connectionString: database.url });
    await blocker.connect();
    try {
      await blocker.query("BEGIN");
      await run(blocker);
    } finally {
      await blocker.end();
    }
  }

  /** Waits until a statement that starts like this waits for a lock. */
  async function waitingBackend(blocker: Client, statement: string) {
    return vi.waitFor(async () => {
      // Inside a transaction the statistics are a snapshot.
      await blocker.query("SELECT pg_stat_clear_snapshot()");
      const { rows } = await blocker.query(
        `SELECT pid, pg_blocking_pids(pid) AS "blockedBy"
         FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'
           AND query ILIKE $1`,
        [`${statement}%`],
      );
      expect(rows).toHaveLength(1);
      return rows[0] as { pid: number; blockedBy: number[] };
    }, 4000);
  }

  async function arrange() {
    const gone = await addDocument("gone.pdf", 2);
    const kept = await addDocument("kept.pdf");
    const { questionId } = await ask();
    const sources = [source(gone.chunkIds[0], 1), source(kept.chunkIds[0], 2)];
    return { gone, kept, saved: reply(questionId, sources) };
  }

  async function expectBothDone(keptChunkId: string) {
    expect(await storedMessages()).toHaveLength(2);
    expect((await storedSources()).map((row) => row.chunkId)).toEqual([
      null,
      keptChunkId,
    ]);
    expect(await getDb().select().from(chunks)).toHaveLength(1);
  }

  it("does not fail the delete or the save, with the delete first", async () => {
    const { gone, kept, saved } = await arrange();

    await withBlocker(async (blocker) => {
      // A chunk that is not cited holds the delete after it has removed the
      // document and the cited chunk.
      await blocker.query("SELECT 1 FROM chunks WHERE id = $1 FOR UPDATE", [
        gone.chunkIds[1],
      ]);
      const deleting = deleteDocument(gone.id);
      const { pid } = await waitingBackend(blocker, 'delete from "documents"');
      const saving = saveReply(saved);
      const save = await waitingBackend(blocker, "select");
      expect(save.blockedBy).toContain(pid);
      await blocker.query("ROLLBACK");

      expect(await deleting).toEqual({ ok: true });
      await saving;
    });

    await expectBothDone(kept.chunkIds[0]);
  });

  it("does not fail the delete or the save, with the save first", async () => {
    const { gone, kept, saved } = await arrange();

    await withBlocker(async (blocker) => {
      // Holds the save at its sources, after it has locked the documents.
      await blocker.query("LOCK TABLE message_sources IN SHARE MODE");
      const saving = saveReply(saved);
      const { pid } = await waitingBackend(
        blocker,
        'insert into "message_sources"',
      );
      const deleting = deleteDocument(gone.id);
      const removal = await waitingBackend(blocker, 'delete from "documents"');
      expect(removal.blockedBy).toContain(pid);
      await blocker.query("ROLLBACK");

      await saving;
      expect(await deleting).toEqual({ ok: true });
    });

    await expectBothDone(kept.chunkIds[0]);
  });
});

describe("logs", () => {
  it("hold no question, answer or excerpt, also when a query fails", async () => {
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
    const { chunkIds } = await addDocument();
    const log = (error: unknown) =>
      logger.error({ err: error }, "Saving failed");

    await ask("secret question\u0000").catch(log);
    const { conversationId, questionId } = await ask("secret question");
    await addQuestion(conversationId, visitor, "secret\u0000").catch(log);
    const secret = { ...source(chunkIds[0]), excerpt: "secret excerpt" };
    await saveReply({
      ...reply(questionId, [secret, secret]),
      content: "secret answer",
    }).catch(log);

    // Only what this test logged itself, without the queries' parameters.
    expect(output.trim().split("\n")).toHaveLength(3);
    expect(output).not.toContain("secret");
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
