import { asc } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { Client } from "pg";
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

import {
  createFakeProvider,
  getAiProvider,
  prices,
  type AiErrorCode,
  type AiProvider,
  type AnswerInput,
  type FakeProviderOptions,
} from "@/shared/ai";
import { configuredCostInMicros, settleUsage } from "@/features/usage";
import {
  configGroup,
  getAiConfig,
  getRetrievalConfig,
} from "@/shared/config";
import { retrievalSchema } from "@/shared/config/retrieval";
import { getDb } from "@/shared/db/client";
import {
  chunks,
  conversations,
  documents,
  messages,
  messageSources,
  usageDaily,
} from "@/shared/db/schema";

import { fakeAdminEnv } from "../../../../tests/support/admin-env";
import { createTestDatabase } from "../../../../tests/support/database";
import { closePool } from "../../../../tests/support/pool";
import {
  dummyTurnstileToken,
  fakeTurnstileEnv,
} from "../../../../tests/support/turnstile-env";
import {
  answerPromptVersion,
  openAnswer,
  writeAnswer,
  type AnswerResult,
  type ChatEvent,
} from "../index";
import { saveReply } from "./conversations";
import { estimateAnswerCost } from "./estimate-answer-cost";

// The whole answer against real pgvector, with the fake provider.

vi.mock("@/shared/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/ai")>()),
  getAiProvider: vi.fn(),
}));

// The real function, which a test can make read the environment again.
vi.mock("@/shared/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/config")>();
  return { ...actual, getRetrievalConfig: vi.fn(actual.getRetrievalConfig) };
});

// The real function, counted.
vi.mock("@/features/usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/usage")>();
  return { ...actual, settleUsage: vi.fn(actual.settleUsage) };
});

// The real function, counted.
vi.mock("./conversations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./conversations")>();
  return { ...actual, saveReply: vi.fn(actual.saveReply) };
});

let database: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  // Empty counts as unset, so that the defaults apply.
  vi.stubEnv("RETRIEVAL_TOP_K", "");
  vi.stubEnv("RETRIEVAL_MIN_SIMILARITY", "");
  // The IP address is stored as an HMAC with a key derived from it.
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
  vi.stubEnv("TURNSTILE_SECRET_KEY", fakeTurnstileEnv.TURNSTILE_SECRET_KEY);
  // The cost of a reservation has the price of the configured models.
  vi.stubEnv("AI_PROVIDER", "fake");
  vi.stubEnv("OPENAI_ANSWER_MODEL", "");
  vi.stubEnv("OPENAI_EMBEDDING_MODEL", "");
  vi.stubEnv("MONTHLY_COST_CAP_USD", "");
  vi.stubEnv("VISITOR_DAILY_LIMIT", "");
  vi.stubEnv("IP_DAILY_LIMIT", "");
});

/** What the answer model was sent, one entry per call. */
let modelCalls: AnswerInput[] = [];

/** What was searched, one entry per search. */
let searches: string[] = [];

function useProvider(
  options?: FakeProviderOptions,
  changes: Partial<AiProvider> = {},
) {
  const fake = { ...createFakeProvider(options), ...changes };
  vi.mocked(getAiProvider).mockReturnValue({
    embed(texts, signal) {
      searches.push(...texts);
      return fake.embed(texts, signal);
    },
    streamAnswer(input, signal) {
      modelCalls.push(input);
      return fake.streamAnswer(input, signal);
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  modelCalls = [];
  searches = [];
  useProvider();
  // In place of Cloudflare, which no test calls.
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ success: true }),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  // Chunks, messages and sources go with their parents.
  await getDb().delete(documents);
  await getDb().delete(conversations);
  // All questions of this file share one IP address, which has a daily limit.
  await getDb().delete(usageDaily);
});

afterAll(async () => {
  await closePool();
  vi.unstubAllEnvs();
  await database?.drop();
});

const visitor = "0b7e6a52-5f0e-4a1f-9d55-3c1f2a9b8e10";
const otherVisitor = "5a1c9e3d-7b42-4f08-a6d1-92e4c0b7f315";
const unknownId = "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d";

const asVisitor = (visitorId: string) =>
  ({
    kind: "visitor",
    visitorId,
    ip: "unknown",
    turnstileToken: dummyTurnstileToken,
  }) as const;

// The fake's vectors are similar for texts that share words.
const question = "secret refunds take how many days";
const closeText = "secret refunds take how many days: five";
const otherText = "secret refunds take how many days: card only";
const farText = "bananas grow in warm climates";

const notFoundText = "I couldn't find this in the help documents.";
const notFoundDone = {
  type: "done",
  outcome: "not_found",
  content: notFoundText,
  sources: [],
};

async function addDocument(
  contents: string[],
  status: "ready" | "processing" | "failed" = "ready",
) {
  const [{ id }] = await getDb()
    .insert(documents)
    .values({ name: "secret-manual.pdf", status })
    .returning({ id: documents.id });
  const embedded = await createFakeProvider().embed(contents);
  if (!embedded.ok) throw new Error(embedded.error.code);

  const added = await getDb()
    .insert(chunks)
    .values(
      contents.map((content, position) => ({
        documentId: id,
        // Apart, so that no continuation applies.
        page: position * 2 + 1,
        position,
        content,
        embedding: embedded.value.vectors[position],
      })),
    )
    .returning({ id: chunks.id });

  return added.map((chunk) => chunk.id);
}

async function open(text = question) {
  const opened = await openAnswer({
    asker: asVisitor(visitor),
    question: text,
  });
  if (!opened.ok) throw new Error(opened.error.code);
  return opened.value;
}

async function answer(text = question) {
  const opened = await open(text);
  const events: ChatEvent[] = [];
  await writeAnswer(opened, (event) => events.push(event));
  return { opened, events };
}

const storedMessages = () =>
  getDb().select().from(messages).orderBy(asc(messages.createdAt));
const storedReplies = async () =>
  (await storedMessages()).filter((row) => row.role === "assistant");
const storedSources = () => getDb().select().from(messageSources);

const types = (events: ChatEvent[]) => events.map((event) => event.type);

/** The output of the logger, and of anything else that writes. */
function captureOutput() {
  let output = "";
  const capture = (chunk: unknown) => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);

  return {
    text: () => output,
    lines: () =>
      output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

/** Makes the database refuse every reply, with its values in the error. */
async function refuseReplies(run: () => Promise<void>) {
  await getDb().execute(
    "ALTER TABLE messages ADD CONSTRAINT refuse CHECK (role <> 'assistant') NOT VALID",
  );
  try {
    await run();
  } finally {
    await getDb().execute("ALTER TABLE messages DROP CONSTRAINT refuse");
  }
}

/** Makes the search fail in the database. */
async function breakSearch(run: () => Promise<void>) {
  await getDb().execute("ALTER TABLE chunks RENAME TO chunks_gone");
  try {
    await run();
  } finally {
    await getDb().execute("ALTER TABLE chunks_gone RENAME TO chunks");
  }
}

const internalError = {
  type: "error",
  code: "INTERNAL_ERROR",
  message: "Something went wrong. Try again.",
  retryable: true,
};

describe("openAnswer", () => {
  it("saves the question and returns the three ids", async () => {
    const result = await openAnswer({ asker: asVisitor(visitor), question });

    const [saved, ...rest] = await storedMessages();
    expect(rest).toEqual([]);
    expect(saved).toMatchObject({ role: "user", content: question });
    expect(result).toEqual({
      ok: true,
      value: {
        conversationId: saved.conversationId,
        questionId: saved.id,
        replyId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f-]{27}$/),
        question,
        reservation: {
          date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          costMicros: expect.any(Number),
        },
      },
    });
    expect(result.ok && result.value.replyId).not.toBe(saved.id);
  });

  it("adds to the visitor's conversation, with a new reply id", async () => {
    const first = await open();

    const result = await openAnswer({
      asker: asVisitor(visitor),
      conversationId: first.conversationId,
      question: "And then?",
    });

    expect(result).toMatchObject({
      ok: true,
      value: { conversationId: first.conversationId },
    });
    expect(result.ok && result.value.replyId).not.toBe(first.replyId);
    expect(await storedMessages()).toHaveLength(2);
  });

  it.each([
    ["another visitor", undefined, otherVisitor],
    ["an unknown conversation", unknownId, visitor],
  ])("gives NOT_FOUND and writes nothing for %s", async (_, id, asker) => {
    const first = await open();
    const before = await storedMessages();

    const result = await openAnswer({
      asker: asVisitor(asker),
      conversationId: id ?? first.conversationId,
      question: "And then?",
    });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await storedMessages()).toEqual(before);
    expect(await getDb().select().from(conversations)).toHaveLength(1);
  });
});

const usageRows = () =>
  getDb().select().from(usageDaily).orderBy(asc(usageDaily.subject));

describe("the bot check of openAnswer", () => {
  const withoutToken = {
    kind: "visitor",
    visitorId: visitor,
    ip: "unknown",
  } as const;

  it("is made before anything is reserved or saved", async () => {
    let seen: unknown[] | undefined;
    vi.mocked(fetch).mockImplementation(async () => {
      seen = [...(await usageRows()), ...(await storedMessages())];
      return Response.json({ success: true });
    });

    await open();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([]);
    expect(await usageRows()).not.toEqual([]);
  });

  it("refuses before anything is reserved, saved or asked", async () => {
    const result = await openAnswer({ asker: withoutToken, question });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "BOT_CHECK_FAILED" },
    });
    expect(await usageRows()).toEqual([]);
    expect(await storedMessages()).toEqual([]);
    expect(await getDb().select().from(conversations)).toEqual([]);
    expect(searches).toEqual([]);
    expect(modelCalls).toEqual([]);
  });

  it("is not made for a follow-up", async () => {
    const first = await open();
    vi.mocked(fetch).mockClear();

    const result = await openAnswer({
      asker: withoutToken,
      conversationId: first.conversationId,
      question: "And then?",
    });

    expect(result).toMatchObject({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("is skipped by the evaluation", async () => {
    const result = await openAnswer({
      asker: { kind: "evaluation", visitorId: visitor },
      question,
    });

    expect(result).toMatchObject({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
  });
});

const today = () => new Date().toISOString().slice(0, 10);

/** The cost of an estimate, with the prices of the configured models. */
function costOf(isFollowUp: boolean, topK = 5) {
  const { embeddingTokens, inputTokens, outputTokens } = estimateAnswerCost({
    question,
    isFollowUp,
    topK,
  });
  const { OPENAI_ANSWER_MODEL, OPENAI_EMBEDDING_MODEL } = getAiConfig();
  const { input, output } = prices.answer[OPENAI_ANSWER_MODEL];
  const embedding = prices.embedding[OPENAI_EMBEDDING_MODEL].input;

  return Math.ceil(
    (inputTokens! * input +
      outputTokens! * output +
      embeddingTokens * embedding) /
      1_000_000,
  );
}

describe("the reservation of openAnswer", () => {
  it("is the worst case of a first question, then of a follow-up", async () => {
    const first = await open();
    const second = await openAnswer({
      asker: asVisitor(visitor),
      conversationId: first.conversationId,
      question,
    });

    expect(costOf(true)).toBeGreaterThan(costOf(false));
    expect(first.reservation).toEqual({
      date: today(),
      costMicros: costOf(false),
    });
    expect(second).toMatchObject({
      ok: true,
      value: { reservation: { costMicros: costOf(true) } },
    });
    expect((await usageRows()).map((row) => row.costMicros)).toContain(
      costOf(false) + costOf(true),
    );
  });

  it("has room for the configured number of excerpts", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "20");
    // The configuration is read once: a new group reads the stubbed value.
    vi.mocked(getRetrievalConfig).mockImplementation(
      configGroup(retrievalSchema),
    );

    try {
      const opened = await open();

      expect(costOf(false, 20)).toBeGreaterThan(costOf(false));
      expect(opened.reservation.costMicros).toBe(costOf(false, 20));
    } finally {
      vi.mocked(getRetrievalConfig).mockReset();
      vi.stubEnv("RETRIEVAL_TOP_K", "");
    }
  });

  const asEvaluation = () =>
    openAnswer({
      asker: { kind: "evaluation", visitorId: visitor },
      question,
    });

  it("counts no question for the evaluation", async () => {
    const result = await asEvaluation();

    expect(result).toMatchObject({
      ok: true,
      value: { reservation: { costMicros: costOf(false) } },
    });
    expect(await usageRows()).toEqual([
      expect.objectContaining({
        subject: "global",
        questions: 0,
        costMicros: costOf(false),
      }),
    ]);
  });

  it("ignores the daily limit for the evaluation, not for a visitor", async () => {
    await getDb()
      .insert(usageDaily)
      .values({ date: today(), subject: `visitor:${visitor}`, questions: 20 });

    const refused = await openAnswer({
      asker: asVisitor(visitor),
      question,
    });

    expect(refused).toMatchObject({
      ok: false,
      error: { code: "VISITOR_LIMIT" },
    });
    expect(await storedMessages()).toEqual([]);
    expect(await asEvaluation()).toMatchObject({ ok: true });
  });

  it("refuses the evaluation at the cap and saves nothing", async () => {
    await getDb()
      .insert(usageDaily)
      .values({ date: today(), subject: "global", costMicros: 3_000_000 });
    const before = await usageRows();

    expect(await asEvaluation()).toMatchObject({
      ok: false,
      error: { code: "DEMO_PAUSED" },
    });
    expect(await storedMessages()).toEqual([]);
    expect(await getDb().select().from(conversations)).toEqual([]);
    expect(await usageRows()).toEqual(before);
  });
});

describe("not found before the model", () => {
  it.each([
    ["there is no document", async () => {}],
    [
      "no document is ready",
      async () => {
        await addDocument([closeText], "processing");
        await addDocument([closeText], "failed");
      },
    ],
    [
      "the best match is below the minimum",
      async () => {
        await addDocument([farText]);
      },
    ],
  ])("is saved without a delta or a model call when %s", async (_, arrange) => {
    await arrange();

    const { opened, events } = await answer();

    expect(events).toEqual([notFoundDone]);
    expect(modelCalls).toEqual([]);
    expect(await storedReplies()).toEqual([
      expect.objectContaining({
        id: opened.replyId,
        replyToId: opened.questionId,
        outcome: "not_found",
        content: notFoundText,
      }),
    ]);
    expect(await storedSources()).toEqual([]);
    expect(saveReply).toHaveBeenCalledTimes(1);
  });
});

describe("answered", () => {
  it("streams, saves the checked answer and sends only the cited sources", async () => {
    const [closest] = await addDocument([closeText, otherText]);
    useProvider({ deltas: ["secret five ", "days [1]", " [9]."] });

    const { opened, events } = await answer();

    expect(events).toEqual([
      { type: "delta", text: "secret five " },
      { type: "delta", text: "days [1]" },
      { type: "delta", text: " [9]." },
      {
        type: "done",
        outcome: "answered",
        content: "secret five days [1].",
        sources: [
          {
            citationNumber: 1,
            documentName: "secret-manual.pdf",
            page: 1,
            excerpt: closeText,
          },
        ],
      },
    ]);
    expect(await storedReplies()).toEqual([
      expect.objectContaining({
        id: opened.replyId,
        replyToId: opened.questionId,
        outcome: "answered",
        content: "secret five days [1].",
      }),
    ]);
    expect(await storedSources()).toEqual([
      expect.objectContaining({
        messageId: opened.replyId,
        chunkId: closest,
        citationNumber: 1,
        excerpt: closeText,
      }),
    ]);
    expect(saveReply).toHaveBeenCalledTimes(1);
  });

  it("asks the model with the excerpts, the question and 400 output tokens", async () => {
    await addDocument([closeText]);

    await answer();

    expect(modelCalls).toHaveLength(1);
    expect(modelCalls[0].maxOutputTokens).toBe(400);
    expect(modelCalls[0].messages).toEqual([
      {
        role: "user",
        content: expect.stringContaining(`<question>\n${question}`),
      },
    ]);
    expect(modelCalls[0].messages[0].content).toContain(closeText);
  });

  it("sends done only after the save has finished", async () => {
    await addDocument([closeText]);
    const opened = await open();
    const events: ChatEvent[] = [];
    const blocker = new Client({ connectionString: database.url });
    await blocker.connect();

    try {
      await blocker.query("BEGIN");
      // Holds the save at its sources.
      await blocker.query("LOCK TABLE message_sources IN SHARE MODE");
      const writing = writeAnswer(opened, (event) => events.push(event));
      await vi.waitFor(async () => {
        await blocker.query("SELECT pg_stat_clear_snapshot()");
        const { rows } = await blocker.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        expect(rows).toHaveLength(1);
      }, 4000);

      expect(types(events)).not.toContain("done");
      await blocker.query("ROLLBACK");
      await writing;
    } finally {
      await blocker.end();
    }

    expect(events.at(-1)).toMatchObject({ type: "done" });
  });
});

describe("not found after the model", () => {
  it("holds NO_ANSWER back and gives the fixed text", async () => {
    await addDocument([closeText]);
    useProvider({ deltas: [" NO", "_ANS", "WER", "\n"] });

    const { events } = await answer();

    expect(events).toEqual([notFoundDone]);
    expect(modelCalls).toHaveLength(1);
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ outcome: "not_found", content: notFoundText }),
    ]);
    expect(await storedSources()).toEqual([]);
  });

  it("replaces an answer without a valid citation, after its deltas", async () => {
    await addDocument([closeText]);
    useProvider({ deltas: ["secret five days ", "[7]."] });

    const { events } = await answer();

    expect(events).toEqual([
      { type: "delta", text: "secret five days " },
      { type: "delta", text: "[7]." },
      notFoundDone,
    ]);
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ outcome: "not_found", content: notFoundText }),
    ]);
    expect(await storedSources()).toEqual([]);
  });
});

describe("a follow-up question", () => {
  const answered = { deltas: ["secret five days [1]."] };

  /** Asks in one conversation. The first call starts it. */
  function conversation() {
    let conversationId: string | undefined;

    return async (text: string, options: FakeProviderOptions = answered) => {
      useProvider(options);
      const opened = await openAnswer({
        asker: asVisitor(visitor),
        conversationId,
        question: text,
      });
      if (!opened.ok) throw new Error(opened.error.code);
      conversationId = opened.value.conversationId;
      await writeAnswer(opened.value, () => {});
    };
  }

  const followUp = (n: number) => `${question} number ${n}`;

  /** The messages of the last model call, without its excerpts and question. */
  const sentHistory = () => modelCalls.at(-1)!.messages.slice(0, -1);

  const exchangeOf = (text: string, reply = "secret five days.") => [
    { role: "user", content: text },
    { role: "assistant", content: reply },
  ];

  beforeEach(async () => {
    await addDocument([closeText]);
  });

  it("is searched alone when it is the first question", async () => {
    await conversation()(question);

    expect(searches).toEqual([question]);
    expect(sentHistory()).toEqual([]);
  });

  it("is searched with the previous question only", async () => {
    const ask = conversation();
    await ask(followUp(1));
    await ask(followUp(2));

    await ask("And after that?");

    expect(searches.at(-1)).toBe(`${followUp(2)}\nAnd after that?`);
  });

  it("sends the last 3 exchanges, oldest first, then the question", async () => {
    const ask = conversation();
    for (const n of [1, 2, 3, 4]) await ask(followUp(n));

    await ask("And after that?");

    expect(sentHistory()).toEqual(
      [2, 3, 4].flatMap((n) => exchangeOf(followUp(n))),
    );
    expect(modelCalls.at(-1)!.messages.at(-1)).toEqual({
      role: "user",
      content: expect.stringContaining("<question>\nAnd after that?"),
    });
  });

  it("follows a question that was not found", async () => {
    const ask = conversation();
    await ask(farText);

    await ask(question);

    expect(searches.at(-1)).toBe(`${farText}\n${question}`);
    expect(sentHistory()).toEqual(exchangeOf(farText, notFoundText));
  });

  it("skips failed, stopped and unanswered questions", async () => {
    const ask = conversation();
    await ask(followUp(1));
    await ask(followUp(2), {
      deltas: ["secret partial "],
      streamError: { code: "UNAVAILABLE", afterDeltas: 1 },
    });
    await ask(followUp(3), { embedError: "TIMEOUT" });
    await refuseReplies(() => ask(followUp(4)));

    await ask("And after that?");

    expect(searches.at(-1)).toBe(`${followUp(1)}\nAnd after that?`);
    expect(sentHistory()).toEqual(exchangeOf(followUp(1)));
  });
});

const failures: [AiErrorCode, string, string, boolean][] = [
  [
    "RATE_LIMITED",
    "ANSWER_FAILED",
    "We couldn't answer right now. Try again.",
    true,
  ],
  [
    "UNAVAILABLE",
    "ANSWER_FAILED",
    "We couldn't answer right now. Try again.",
    true,
  ],
  ["TIMEOUT", "ANSWER_TIMEOUT", "The answer took too long. Try again.", true],
  [
    "QUOTA_EXHAUSTED",
    "SERVICE_UNAVAILABLE",
    "The assistant is not available right now.",
    false,
  ],
  [
    "INVALID_REQUEST",
    "SERVICE_UNAVAILABLE",
    "The assistant is not available right now.",
    false,
  ],
];

async function expectErrorReply(replyId: string) {
  expect(await storedReplies()).toEqual([
    expect.objectContaining({ id: replyId, outcome: "error", content: "" }),
  ]);
  expect(await storedSources()).toEqual([]);
  expect(saveReply).toHaveBeenCalledTimes(1);
}

describe("error", () => {
  it.each(failures)(
    "saves error and sends one event when the model fails with %s",
    async (providerCode, code, message, retryable) => {
      await addDocument([closeText]);
      useProvider({
        deltas: ["secret five ", "days [1]."],
        streamError: { code: providerCode, afterDeltas: 1 },
      });

      const { opened, events } = await answer();

      expect(events).toStrictEqual([
        { type: "delta", text: "secret five " },
        { type: "error", code, message, retryable },
      ]);
      await expectErrorReply(opened.replyId);
    },
  );

  it.each(failures)(
    "saves error and sends one event when the search fails with %s",
    async (providerCode, code, message, retryable) => {
      await addDocument([closeText]);
      useProvider({ embedError: providerCode });

      const { opened, events } = await answer();

      expect(events).toStrictEqual([
        { type: "error", code, message, retryable },
      ]);
      expect(modelCalls).toEqual([]);
      await expectErrorReply(opened.replyId);
    },
  );

  it("is INTERNAL_ERROR when the search fails in the database", async () => {
    await breakSearch(async () => {
      const { opened, events } = await answer();

      expect(events).toStrictEqual([internalError]);
      await expectErrorReply(opened.replyId);
    });
  });

  it("is INTERNAL_ERROR when the provider throws", async () => {
    await addDocument([closeText]);
    useProvider(undefined, {
      async *streamAnswer() {
        yield { type: "delta", text: "secret five " };
        throw new Error("secret provider text");
      },
    });

    const { opened, events } = await answer();

    expect(events).toStrictEqual([
      { type: "delta", text: "secret five " },
      internalError,
    ]);
    await expectErrorReply(opened.replyId);
  });

  it("is INTERNAL_ERROR when the stream has no final event", async () => {
    await addDocument([closeText]);
    useProvider(undefined, {
      async *streamAnswer() {
        yield { type: "delta", text: "secret five [1]" };
      },
    });

    const { opened, events } = await answer();

    expect(events.at(-1)).toStrictEqual(internalError);
    await expectErrorReply(opened.replyId);
  });
});

/** Resolves when the signal aborts. */
function aborted(signal: AbortSignal | undefined): Promise<void> {
  if (!signal) throw new Error("The call got no signal.");
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

describe("a disconnect", () => {
  beforeEach(async () => {
    await addDocument([closeText]);
  });

  /** Opens a question and answers it with a signal that `visitorLeaves`. */
  async function start() {
    const opened = await open();
    const events: ChatEvent[] = [];
    const controller = new AbortController();
    const output = captureOutput();

    return {
      opened,
      events,
      output,
      signal: controller.signal,
      visitorLeaves: () => controller.abort(),
      write: () =>
        writeAnswer(
          opened,
          (event) => events.push(event),
          controller.signal,
        ),
    };
  }

  /** One error reply, the reason in the log, and no failure of the provider. */
  async function expectDisconnected({
    opened,
    output,
  }: Awaited<ReturnType<typeof start>>) {
    await expectErrorReply(opened.replyId);
    const lines = output.lines();
    const saved = lines.find((line) => line.msg === "Answer saved");
    expect(saved).toMatchObject({
      outcome: "error",
      reason: "client_disconnected",
    });
    expect(saved).not.toHaveProperty("errorCode");
    // Warnings and errors are above 30.
    expect(lines.filter((line) => line.level > 30)).toEqual([]);
    expect(output.text()).not.toContain("secret");
  }

  it("during the search aborts the embedding call and asks no model", async () => {
    const reached = Promise.withResolvers<void>();
    let embedSignal: AbortSignal | undefined;
    useProvider(undefined, {
      async embed(texts, signal) {
        embedSignal = signal;
        reached.resolve();
        await aborted(signal);
        return createFakeProvider().embed(texts, signal);
      },
    });
    const run = await start();

    const writing = run.write();
    await reached.promise;
    expect(embedSignal?.aborted).toBe(false);
    run.visitorLeaves();
    await writing;

    expect(embedSignal?.aborted).toBe(true);
    expect(modelCalls).toEqual([]);
    await expectDisconnected(run);
  });

  it("asks no model when the embedding still succeeds", async () => {
    const run = await start();
    useProvider(undefined, {
      async embed(texts) {
        run.visitorLeaves();
        return createFakeProvider().embed(texts);
      },
    });

    await run.write();

    expect(modelCalls).toEqual([]);
    await expectDisconnected(run);
  });

  it("during the answer aborts the provider call", async () => {
    const reached = Promise.withResolvers<void>();
    let answerSignal: AbortSignal | undefined;
    useProvider(undefined, {
      async *streamAnswer(input, signal) {
        answerSignal = signal;
        yield { type: "delta", text: "secret five [1]" };
        reached.resolve();
        await aborted(signal);
        yield* createFakeProvider().streamAnswer(input, signal);
      },
    });
    const run = await start();

    const writing = run.write();
    await reached.promise;
    expect(answerSignal?.aborted).toBe(false);
    run.visitorLeaves();
    await writing;

    expect(answerSignal?.aborted).toBe(true);
    await expectDisconnected(run);
  });

  it("before the answer starts asks no model", async () => {
    const run = await start();
    run.visitorLeaves();

    await run.write();

    expect(modelCalls).toEqual([]);
    await expectDisconnected(run);
  });

  it("saves the checked answer when the model completes anyway", async () => {
    const run = await start();
    useProvider(undefined, {
      async *streamAnswer() {
        yield { type: "delta", text: "secret five days [1]." };
        run.visitorLeaves();
        yield { type: "completed", usage: { inputTokens: 1, outputTokens: 1 } };
      },
    });

    await run.write();

    expect(run.signal.aborted).toBe(true);
    expect(await storedReplies()).toEqual([
      expect.objectContaining({
        outcome: "answered",
        content: "secret five days [1].",
      }),
    ]);
    expect(await storedSources()).toHaveLength(1);
  });

  it("during the save still saves the checked answer", async () => {
    useProvider({ deltas: ["secret five days [1]."] });
    const run = await start();
    const blocker = new Client({ connectionString: database.url });
    await blocker.connect();

    try {
      await blocker.query("BEGIN");
      // Holds the save at its sources.
      await blocker.query("LOCK TABLE message_sources IN SHARE MODE");
      const writing = run.write();
      await vi.waitFor(async () => {
        await blocker.query("SELECT pg_stat_clear_snapshot()");
        const { rows } = await blocker.query(
          `SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        expect(rows).toHaveLength(1);
      }, 4000);

      run.visitorLeaves();
      await blocker.query("ROLLBACK");
      await writing;
    } finally {
      await blocker.end();
    }

    expect(await storedReplies()).toEqual([
      expect.objectContaining({ outcome: "answered" }),
    ]);
    expect(await storedSources()).toHaveLength(1);
    expect(saveReply).toHaveBeenCalledTimes(1);
  });
});

/** An answer whose calls report these tokens: it costs 9 millionths. */
function useCountedProvider(deltas = ["secret five days [1]."]) {
  const fake = createFakeProvider();
  useProvider(undefined, {
    async embed(texts, signal) {
      const embedded = await fake.embed(texts, signal);
      if (!embedded.ok) return embedded;
      const usage = { inputTokens: 100, outputTokens: 0 };
      return { ok: true, value: { ...embedded.value, usage } };
    },
    async *streamAnswer() {
      for (const text of deltas) yield { type: "delta", text };
      yield { type: "completed", usage: { inputTokens: 30, outputTokens: 8 } };
    },
  });
}

const globalRow = async () =>
  (await usageRows()).find((row) => row.subject === "global");

/** Embedding and answer input are stored together (ADR 0022). */
const settled = { costMicros: 9, inputTokens: 130, outputTokens: 8 };

/** The reservation of a first question, with nothing corrected. */
const kept = () => ({
  costMicros: costOf(false),
  inputTokens: 0,
  outputTokens: 0,
});

/** The questions that count toward the daily limits: visitor and IP. */
const countedQuestions = async () =>
  (await usageRows())
    .filter((row) => row.subject !== "global")
    .map((row) => row.questions);

/**
 * Starts `run` while a lock holds the settlement, calls `held` when it waits
 * there, then releases it and waits for the end of `run`.
 */
async function withHeldSettlement(
  run: () => Promise<void>,
  held: () => Promise<void> | void,
) {
  const blocker = new Client({ connectionString: database.url });
  await blocker.connect();

  try {
    await blocker.query("BEGIN");
    await blocker.query(
      "SELECT 1 FROM usage_daily WHERE subject = 'global' FOR UPDATE",
    );
    const running = run();
    await vi.waitFor(async () => {
      await blocker.query("SELECT pg_stat_clear_snapshot()");
      const { rows } = await blocker.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      expect(rows).toHaveLength(1);
    }, 4000);

    await held();
    await blocker.query("ROLLBACK");
    await running;
  } finally {
    await blocker.end();
  }
}

describe("the settlement", () => {
  beforeEach(async () => {
    await addDocument([closeText]);
  });

  it("has the real embedding, input and output tokens when answered", async () => {
    useCountedProvider();

    const { opened } = await answer();

    expect(await globalRow()).toMatchObject(settled);
    expect(settleUsage).toHaveBeenCalledExactlyOnceWith(opened.reservation, {
      embeddingTokens: 100,
      inputTokens: 30,
      outputTokens: 8,
    });
  });

  it.each([
    ["NO_ANSWER", ["NO_ANSWER"]],
    ["an answer without a valid citation", ["secret five days [7]."]],
  ])("has the usage of both calls for %s", async (_, deltas) => {
    useCountedProvider(deltas);

    const { events } = await answer();

    expect(events.at(-1)).toEqual(notFoundDone);
    expect(await globalRow()).toMatchObject(settled);
    expect(await countedQuestions()).toEqual([1, 1]);
    expect(settleUsage).toHaveBeenCalledTimes(1);
  });

  it("has the embedding usage only when nothing passes the threshold", async () => {
    useCountedProvider();

    const { events } = await answer(farText);

    expect(events).toEqual([notFoundDone]);
    expect(modelCalls).toEqual([]);
    expect(await globalRow()).toMatchObject({
      costMicros: 2,
      inputTokens: 100,
      outputTokens: 0,
    });
    expect(await countedQuestions()).toEqual([1, 1]);
    expect(settleUsage).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void]>([
    ["the search", () => useProvider({ embedError: "TIMEOUT" })],
    [
      "the model, before the text",
      () => useProvider({ streamError: { code: "UNAVAILABLE" } }),
    ],
    [
      "the model, in the middle of the text",
      () =>
        useProvider({
          streamError: { code: "UNAVAILABLE", afterDeltas: 1 },
        }),
    ],
    [
      "an unexpected error",
      () =>
        useProvider(undefined, {
          async *streamAnswer() {
            yield { type: "delta", text: "secret five " };
            throw new Error("secret provider text");
          },
        }),
    ],
  ])("keeps the reserved cost after a failure of %s", async (_, arrange) => {
    arrange();

    const { events } = await answer();

    expect(events.at(-1)).toMatchObject({ type: "error" });
    expect(await globalRow()).toMatchObject(kept());
    expect(await countedQuestions()).toEqual([1, 1]);
    expect(settleUsage).not.toHaveBeenCalled();
  });

  it.each(["embed", "streamAnswer"] as const)(
    "keeps the reserved cost when the visitor leaves during %s",
    async (step) => {
      const controller = new AbortController();
      const fake = createFakeProvider();
      useProvider(
        undefined,
        step === "embed"
          ? {
              async embed(texts) {
                controller.abort();
                return fake.embed(texts);
              },
            }
          : {
              async *streamAnswer(input, signal) {
                controller.abort();
                yield* fake.streamAnswer(input, signal);
              },
            },
      );
      const opened = await open();

      await writeAnswer(opened, () => {}, controller.signal);

      expect(await storedReplies()).toEqual([
        expect.objectContaining({ outcome: "error" }),
      ]);
      expect(await globalRow()).toMatchObject(kept());
      expect(await countedQuestions()).toEqual([1, 1]);
      expect(settleUsage).not.toHaveBeenCalled();
    },
  );

  it("is made for an answer that the model completed for a visitor who left", async () => {
    const controller = new AbortController();
    useProvider(undefined, {
      async *streamAnswer() {
        yield { type: "delta", text: "secret five days [1]." };
        controller.abort();
        yield { type: "completed", usage: { inputTokens: 30, outputTokens: 8 } };
      },
    });
    const opened = await open();

    await writeAnswer(opened, () => {}, controller.signal);

    expect(await globalRow()).toMatchObject({ outputTokens: 8 });
    expect((await globalRow())!.costMicros).toBeLessThan(costOf(false));
    expect(settleUsage).toHaveBeenCalledTimes(1);
  });

  it("comes before the save, and a leaving visitor does not cancel it", async () => {
    useCountedProvider();
    const opened = await open();
    const events: ChatEvent[] = [];
    const controller = new AbortController();
    let ended = false;

    await withHeldSettlement(
      () =>
        writeAnswer(
          opened,
          (event) => events.push(event),
          controller.signal,
        ).then(() => {
          ended = true;
        }),
      () => {
        controller.abort();
        expect(ended).toBe(false);
        expect(saveReply).not.toHaveBeenCalled();
        expect(types(events)).not.toContain("done");
      },
    );

    expect(await globalRow()).toMatchObject(settled);
    expect(types(events).at(-1)).toBe("done");
  });

  it("is made when saving the reply fails", async () => {
    useCountedProvider();

    await refuseReplies(async () => {
      const { events } = await answer();

      expect(events.at(-1)).toEqual(internalError);
    });

    expect(await storedReplies()).toEqual([]);
    expect(await globalRow()).toMatchObject(settled);
    expect(settleUsage).toHaveBeenCalledTimes(1);
  });

  it("keeps the reserved cost and still gives done when it fails", async () => {
    useCountedProvider();
    const opened = await open();
    const events: ChatEvent[] = [];
    const output = captureOutput();

    await getDb().execute("ALTER TABLE usage_daily RENAME TO usage_gone");
    try {
      await writeAnswer(opened, (event) => events.push(event));
    } finally {
      await getDb().execute("ALTER TABLE usage_gone RENAME TO usage_daily");
    }

    expect(types(events)).toEqual(["delta", "done"]);
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ outcome: "answered" }),
    ]);
    expect(await globalRow()).toMatchObject(kept());
    expect(output.lines()).toContainEqual(
      expect.objectContaining({
        msg: "The usage could not be settled",
        reservedMicros: costOf(false),
      }),
    );
    expect(output.text()).not.toContain("secret");
    expect(settleUsage).toHaveBeenCalledTimes(1);
  });

  it("is made for an evaluation answer too", async () => {
    useCountedProvider();
    const opened = await openAnswer({
      asker: { kind: "evaluation", visitorId: visitor },
      question,
    });
    if (!opened.ok) throw new Error(opened.error.code);

    await writeAnswer(opened.value, () => {});

    expect(await usageRows()).toEqual([
      expect.objectContaining({ subject: "global", ...settled }),
    ]);
  });
});

describe("a save that fails", () => {
  it.each([
    ["answered", {}],
    ["error", { streamError: { code: "TIMEOUT" as const } }],
  ])(
    "sends INTERNAL_ERROR and no done, after one attempt (%s)",
    async (_, options) => {
      await addDocument([closeText]);
      useProvider(options);

      await refuseReplies(async () => {
        const { events } = await answer();

        expect(events.filter((event) => event.type !== "delta")).toStrictEqual([
          internalError,
        ]);
      });

      expect(saveReply).toHaveBeenCalledTimes(1);
      // The question stays without a reply.
      expect(await storedMessages()).toEqual([
        expect.objectContaining({ role: "user" }),
      ]);
    },
  );

  it("does not reject when the database fails at every step", async () => {
    const opened = await open();
    const events: ChatEvent[] = [];

    await breakSearch(() =>
      refuseReplies(async () => {
        await expect(
          writeAnswer(opened, (event) => events.push(event)),
        ).resolves.toStrictEqual({
          outcome: "error",
          errorCode: "INTERNAL_ERROR",
        });
      }),
    );

    expect(events).toStrictEqual([internalError]);
  });
});

describe("a send that throws", () => {
  it("does not stop the answer or its save", async () => {
    await addDocument([closeText]);
    const opened = await open();
    const send = vi.fn(() => {
      throw new Error("secret: the stream is closed");
    });
    const output = captureOutput();

    await expect(writeAnswer(opened, send)).resolves.toMatchObject({
      outcome: "answered",
    });

    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "done" }),
    );
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ id: opened.replyId, outcome: "answered" }),
    ]);
    expect(saveReply).toHaveBeenCalledTimes(1);
    expect(output.text()).not.toContain("secret");
  });

  it("does not reject after a failed save either", async () => {
    const opened = await open();

    await refuseReplies(async () => {
      await expect(
        writeAnswer(opened, () => {
          throw new Error("closed");
        }),
      ).resolves.toMatchObject({
        outcome: "error",
        errorCode: "INTERNAL_ERROR",
      });
    });
  });
});

describe("the result of writeAnswer", () => {
  let chunkIds: string[];

  beforeEach(async () => {
    chunkIds = await addDocument([closeText, otherText]);
  });

  /** The two chunks of the document, the best match first. */
  const retrieved = () =>
    [closeText, otherText].map((content, index) => ({
      chunkId: chunkIds[index],
      documentName: "secret-manual.pdf",
      page: index * 2 + 1,
      content,
      similarity: expect.any(Number),
    }));

  const usage = { embeddingTokens: 100, inputTokens: 30, outputTokens: 8 };

  const notFound = {
    outcome: "not_found",
    content: notFoundText,
    sources: [],
  };

  async function resultOf(text = question, signal?: AbortSignal) {
    const opened = await open(text);
    const events: ChatEvent[] = [];
    const output = captureOutput();
    const result: AnswerResult = await writeAnswer(
      opened,
      (event) => events.push(event),
      signal,
    );
    const lines = output.lines();
    // Neither text nor chunks in the log.
    expect(output.text()).not.toContain("secret");
    for (const line of lines) expect(line).not.toHaveProperty("chunks");
    vi.restoreAllMocks();

    return { result, events, lines };
  }

  it("is the answer, its sources, all chunks and the tokens", async () => {
    useCountedProvider();

    const { result } = await resultOf();

    expect(result).toStrictEqual({
      outcome: "answered",
      content: "secret five days [1].",
      sources: [
        {
          citationNumber: 1,
          chunkId: chunkIds[0],
          documentName: "secret-manual.pdf",
          page: 1,
          excerpt: closeText,
          score: expect.any(Number),
        },
      ],
      chunks: retrieved(),
      usage,
    });
    // The caller computes the cost, with the exported formula.
    if (result.outcome !== "answered") throw new Error(result.outcome);
    expect(configuredCostInMicros(result.usage)).toBe(settled.costMicros);
    expect(answerPromptVersion).toMatch(/\S/);
  });

  it("says below_threshold, with the chunks and their scores", async () => {
    useCountedProvider();

    const { result, events, lines } = await resultOf(farText);

    expect(modelCalls).toEqual([]);
    expect(events).toStrictEqual([notFoundDone]);
    expect(result).toStrictEqual({
      ...notFound,
      reason: "below_threshold",
      chunks: expect.any(Array),
      usage: { embeddingTokens: 100, inputTokens: 0, outputTokens: 0 },
    });
    if (result.outcome !== "not_found") throw new Error(result.outcome);
    expect(result.chunks.map((chunk) => chunk.chunkId).sort()).toEqual(
      [...chunkIds].sort(),
    );
    const { RETRIEVAL_MIN_SIMILARITY } = getRetrievalConfig();
    for (const { similarity } of result.chunks) {
      expect(similarity).toBeLessThan(RETRIEVAL_MIN_SIMILARITY);
    }
    for (const line of lines) expect(line).not.toHaveProperty("reason");
  });

  it.each([
    ["no_answer", ["NO_ANSWER"]],
    ["no_valid_citation", ["secret five days [7]."]],
  ])("says %s after the model", async (reason, deltas) => {
    useCountedProvider(deltas);

    const { result, events, lines } = await resultOf();

    expect(events.at(-1)).toStrictEqual(notFoundDone);
    expect(result).toStrictEqual({
      ...notFound,
      reason,
      chunks: retrieved(),
      usage,
    });
    for (const line of lines) expect(line).not.toHaveProperty("reason");
  });

  it("has no chunks when the search fails", async () => {
    useProvider({ embedError: "TIMEOUT" });

    const { result } = await resultOf();

    expect(result).toStrictEqual({ outcome: "error", errorCode: "TIMEOUT" });
  });

  it("keeps the chunks when the model fails", async () => {
    useProvider({ streamError: { code: "UNAVAILABLE" } });

    const { result } = await resultOf();

    expect(result).toStrictEqual({
      outcome: "error",
      errorCode: "UNAVAILABLE",
      chunks: retrieved(),
    });
  });

  it("keeps the chunks after an unexpected error", async () => {
    useProvider(undefined, {
      async *streamAnswer() {
        yield { type: "delta", text: "secret five " };
        throw new Error("secret provider text");
      },
    });

    const { result } = await resultOf();

    expect(result).toStrictEqual({
      outcome: "error",
      errorCode: "INTERNAL_ERROR",
      chunks: retrieved(),
    });
  });

  it("is INTERNAL_ERROR with the chunks when the save fails", async () => {
    useCountedProvider();

    await refuseReplies(async () => {
      const { result } = await resultOf();

      expect(result).toStrictEqual({
        outcome: "error",
        errorCode: "INTERNAL_ERROR",
        chunks: retrieved(),
      });
    });
  });

  it("is INTERNAL_ERROR when an error reply cannot be saved", async () => {
    useProvider({ streamError: { code: "TIMEOUT" } });

    await refuseReplies(async () => {
      const { result } = await resultOf();

      expect(result).toStrictEqual({
        outcome: "error",
        errorCode: "INTERNAL_ERROR",
        chunks: retrieved(),
      });
    });
  });

  it("is INTERNAL_ERROR when the visitor leaves, with the chunks", async () => {
    const controller = new AbortController();
    useProvider(undefined, {
      async embed(texts) {
        controller.abort();
        return createFakeProvider().embed(texts);
      },
    });

    const { result } = await resultOf(question, controller.signal);

    expect(result).toStrictEqual({
      outcome: "error",
      errorCode: "INTERNAL_ERROR",
      chunks: retrieved(),
    });
  });
});

describe("logs", () => {
  const tokens = expect.any(Number);

  async function logged(run: () => Promise<unknown>) {
    const output = captureOutput();
    await run();
    const lines = output.lines();
    expect(output.text()).not.toContain("secret");
    vi.restoreAllMocks();
    return lines;
  }

  it("hold the outcome, durations, chunk count and token counts", async () => {
    await addDocument([closeText, otherText]);
    useProvider({ deltas: ["secret five days [1]."] });

    const lines = await logged(() => answer());

    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "Answer saved",
        outcome: "answered",
        chunkCount: 2,
        embeddingTokens: tokens,
        inputTokens: tokens,
        outputTokens: tokens,
        searchMs: expect.any(Number),
        modelMs: expect.any(Number),
        durationMs: expect.any(Number),
      }),
    );
  });

  it("hold the provider code of a failure, and no text", async () => {
    await addDocument([closeText]);
    useProvider({
      deltas: ["secret five "],
      streamError: { code: "UNAVAILABLE", afterDeltas: 1 },
    });

    const lines = await logged(() => answer());

    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: "Answer saved",
        outcome: "error",
        errorCode: "UNAVAILABLE",
        chunkCount: 1,
        durationMs: expect.any(Number),
      }),
    );
  });

  it("hold no text when the save fails", async () => {
    await addDocument([closeText]);
    useProvider({ deltas: ["secret five days [1]."] });

    await refuseReplies(async () => {
      const lines = await logged(() => answer());

      expect(lines).toContainEqual(
        expect.objectContaining({
          msg: "The reply could not be saved",
          outcome: "answered",
          chunkCount: 1,
          durationMs: expect.any(Number),
          // Check violation: the error itself is logged, as name and code.
          err: expect.objectContaining({
            cause: expect.objectContaining({ code: "23514" }),
          }),
        }),
      );
    });
  });
});

it("uses nothing of HTTP or Next.js", () => {
  const code = readFileSync(
    new URL("./answer-question.ts", import.meta.url),
    "utf8",
  );

  expect(code).not.toMatch(/\bRequest\b|\bResponse\b|["']next[/"']/);
});
