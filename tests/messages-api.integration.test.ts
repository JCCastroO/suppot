import { asc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";

import { POST } from "@/app/api/messages/route";
import {
  createFakeProvider,
  getAiProvider,
  type AiProvider,
  type FakeProviderOptions,
} from "@/shared/ai";
import { getDb } from "@/shared/db/client";
import {
  chunks,
  conversations,
  documents,
  messages,
  messageSources,
  usageDaily,
} from "@/shared/db/schema";

import { fakeAdminEnv } from "./support/admin-env";
import { appFolder, publicRoutes } from "./support/app-routes";
import { createTestDatabase } from "./support/database";
import { closePool } from "./support/pool";
import { dummyTurnstileToken, fakeTurnstileEnv } from "./support/turnstile-env";

// `POST /api/messages` with its route, on a real database, with the fake
// provider.

const { jar, cookiesSet } = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  cookiesSet: [] as string[],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => {
      cookiesSet.push(name);
      jar.set(name, value);
    },
  }),
}));
// Outside a request, the real functions throw.
vi.mock("next/server", () => ({ connection: vi.fn(), after: vi.fn() }));
vi.mock("@/shared/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/ai")>()),
  getAiProvider: vi.fn(),
}));

let database: Awaited<ReturnType<typeof createTestDatabase>>;

/** In place of Cloudflare, which no test calls. */
let siteverify: MockInstance<typeof fetch>;

/** The calls of the provider, by name. */
let providerCalls: string[] = [];

function useProvider(
  options?: FakeProviderOptions,
  changes: Partial<AiProvider> = {},
) {
  const fake = { ...createFakeProvider(options), ...changes };
  vi.mocked(getAiProvider).mockReturnValue({
    embed(texts, signal) {
      providerCalls.push("embed");
      return fake.embed(texts, signal);
    },
    streamAnswer(input, signal) {
      providerCalls.push("streamAnswer");
      return fake.streamAnswer(input, signal);
    },
  });
}

/** A provider that stops after its first delta, until `release` is called. */
function usePausedProvider() {
  const finished = vi.fn();
  const released = Promise.withResolvers<void>();

  useProvider(undefined, {
    async *streamAnswer() {
      yield { type: "delta", text: "secret five " };
      await released.promise;
      yield { type: "delta", text: "days [1]." };
      finished();
      yield { type: "completed", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });

  return { release: () => released.resolve(), finished };
}

const question = "secret refunds take how many days";

beforeAll(async () => {
  database = await createTestDatabase();
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
  vi.stubEnv("TURNSTILE_SECRET_KEY", fakeTurnstileEnv.TURNSTILE_SECRET_KEY);
  // Empty counts as unset, so that the defaults apply.
  vi.stubEnv("RETRIEVAL_TOP_K", "");
  vi.stubEnv("RETRIEVAL_MIN_SIMILARITY", "");
  // The cost of a reservation has the price of the configured models.
  vi.stubEnv("AI_PROVIDER", "fake");
  vi.stubEnv("OPENAI_ANSWER_MODEL", "");
  vi.stubEnv("OPENAI_EMBEDDING_MODEL", "");
  vi.stubEnv("MONTHLY_COST_CAP_USD", "");
  vi.stubEnv("VISITOR_DAILY_LIMIT", "");
  vi.stubEnv("IP_DAILY_LIMIT", "");
  vi.clearAllMocks();
  jar.clear();
  cookiesSet.length = 0;
  providerCalls = [];
  useProvider();
  siteverify = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ success: true }));

  const [{ id: documentId }] = await getDb()
    .insert(documents)
    .values({ name: "manual.pdf", status: "ready" })
    .returning({ id: documents.id });
  const content = `${question}: five`;
  const embedded = await createFakeProvider().embed([content]);
  if (!embedded.ok) throw new Error(embedded.error.code);
  await getDb().insert(chunks).values({
    documentId,
    page: 3,
    position: 0,
    content,
    embedding: embedded.value.vectors[0],
  });
});

afterEach(async () => {
  // So that no answer of this test is still writing.
  await Promise.all(endings());
  vi.restoreAllMocks();
  await getDb().delete(documents);
  await getDb().delete(conversations);
  // Requests without an IP address share one, which has a daily limit.
  await getDb().delete(usageDaily);
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await closePool();
  await database?.drop();
});

/** The promises of what was registered with `after`. */
const endings = () =>
  vi.mocked(after).mock.calls.map(([task]) => {
    if (typeof task !== "function") throw new Error("Expected a function");
    return Promise.resolve(task());
  });

/** A new conversation gets a token, unless the body says other. */
const withToken = (body: object) =>
  "conversationId" in body && body.conversationId !== undefined
    ? body
    : { turnstileToken: dummyTurnstileToken, ...body };

function post(
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const text =
    typeof body === "string" ? body : JSON.stringify(withToken(body as object));
  return POST(
    new Request("http://localhost/api/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(text)),
        ...headers,
      },
      body: text,
      signal,
    }),
  );
}

type Event = { event: string; data: Record<string, unknown> };

/** The events of a text, in the exact form that is sent. */
function parseEvents(text: string): Event[] {
  if (text === "") return [];
  expect(text.endsWith("\n\n")).toBe(true);

  return text
    .slice(0, -2)
    .split("\n\n")
    .map((block) => {
      const match = /^event: (\w+)\ndata: (.+)$/.exec(block);
      if (!match) throw new Error(`Not an event: ${JSON.stringify(block)}`);
      return { event: match[1], data: JSON.parse(match[2]) };
    });
}

const eventsOf = async (response: Response) =>
  parseEvents(await response.text());

const names = (events: Event[]) => events.map(({ event }) => event);

const storedMessages = () =>
  getDb().select().from(messages).orderBy(asc(messages.createdAt));
const storedReplies = async () =>
  (await storedMessages()).filter((row) => row.role === "assistant");
const storedConversations = () => getDb().select().from(conversations);
const usageRows = () =>
  getDb().select().from(usageDaily).orderBy(asc(usageDaily.subject));

/** Asks once, to the end. Returns the id of the conversation. */
async function startedConversation() {
  const events = await eventsOf(await post({ question }));
  return events[0].data.conversationId as string;
}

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
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

describe("an invalid request", () => {
  it.each([
    ["no question", {}],
    ["a blank question", { question: "  " }],
    ["a question that is too long", { question: "a".repeat(501) }],
    ["a conversation id that is no UUID", { question, conversationId: "1" }],
    ["text that is no JSON", "secret"],
  ])("gives 400 INVALID_INPUT and writes nothing for %s", async (_, body) => {
    const response = await post(body);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_INPUT" },
    });
    expect(cookiesSet).toEqual([]);
    expect(providerCalls).toEqual([]);
    expect(await storedConversations()).toEqual([]);
    expect(await storedMessages()).toEqual([]);
    expect(await usageRows()).toEqual([]);
    expect(after).not.toHaveBeenCalled();
  });
});

describe("a conversation that is not the visitor's", () => {
  const unknownId = "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d";

  it.each([
    ["is unknown", () => {}, unknownId],
    ["is unknown, without a cookie", () => jar.clear(), unknownId],
    ["comes without a cookie", () => jar.clear(), undefined],
    [
      "comes with a forged cookie",
      () => jar.set("visitor", `${unknownId}.${"A".repeat(43)}`),
      undefined,
    ],
    [
      "belongs to another visitor",
      async () => {
        jar.clear();
        await startedConversation();
      },
      undefined,
    ],
  ])("gives 404 NOT_FOUND when it %s", async (_, arrange, id) => {
    const conversationId = await startedConversation();
    await arrange();
    const before = await storedMessages();
    const usageBefore = await usageRows();
    cookiesSet.length = 0;
    providerCalls = [];
    vi.mocked(after).mockClear();

    const response = await post({
      question,
      conversationId: id ?? conversationId,
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "NOT_FOUND", message: "The conversation was not found." },
    });
    expect(cookiesSet).toEqual([]);
    expect(providerCalls).toEqual([]);
    expect(await storedMessages()).toEqual(before);
    expect(await usageRows()).toEqual(usageBefore);
    expect(after).not.toHaveBeenCalled();
  });
});

describe("the visitor cookie", () => {
  it("is given once, to a visitor without one", async () => {
    const conversationId = await startedConversation();
    expect(cookiesSet).toEqual(["visitor"]);
    cookiesSet.length = 0;

    const response = await post({ question, conversationId });

    expect(response.status).toBe(200);
    expect((await eventsOf(response))[0].data.conversationId).toBe(
      conversationId,
    );
    expect(cookiesSet).toEqual([]);
  });

  it("is replaced when it is not valid", async () => {
    jar.set("visitor", "nonsense");

    await startedConversation();

    expect(cookiesSet).toEqual(["visitor"]);
    expect(jar.get("visitor")).not.toBe("nonsense");
  });
});

describe("a follow-up question", () => {
  it("is searched with the previous one, and the model sees the first exchange", async () => {
    const fake = createFakeProvider({ deltas: ["secret five days [1]."] });
    const embed = vi.fn(fake.embed);
    const streamAnswer = vi.fn(fake.streamAnswer);
    useProvider(undefined, { embed, streamAnswer });
    const conversationId = await startedConversation();

    const events = await eventsOf(
      await post({ question: "And after that?", conversationId }),
    );

    expect(events.at(-1)!.event).toBe("done");
    expect(embed).toHaveBeenCalledTimes(2);
    expect(embed.mock.calls[1][0]).toEqual([`${question}\nAnd after that?`]);
    expect(streamAnswer).toHaveBeenCalledTimes(2);
    expect(streamAnswer.mock.calls[1][0].messages).toEqual([
      { role: "user", content: question },
      { role: "assistant", content: "secret five days." },
      {
        role: "user",
        content: expect.stringContaining("<question>\nAnd after that?"),
      },
    ]);
  });
});

describe("the event stream", () => {
  it("has the headers of an event stream", async () => {
    const response = await post({ question });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe(
      "no-store, no-transform",
    );
  });

  it("sends start, the deltas and done, then closes", async () => {
    useProvider({ deltas: ["secret five ", "days [1]."] });

    const events = await eventsOf(await post({ question }));

    const [conversation] = await storedConversations();
    const [reply] = await storedReplies();
    expect(events).toEqual([
      {
        event: "start",
        data: { conversationId: conversation.id, messageId: reply.id },
      },
      { event: "delta", data: { text: "secret five " } },
      { event: "delta", data: { text: "days [1]." } },
      {
        event: "done",
        data: {
          outcome: "answered",
          content: "secret five days [1].",
          sources: [
            {
              citationNumber: 1,
              documentName: "manual.pdf",
              page: 3,
              excerpt: `${question}: five`,
            },
          ],
        },
      },
    ]);
  });

  it("sends done without a delta when nothing is found", async () => {
    const events = await eventsOf(
      await post({ question: "bananas grow in warm climates" }),
    );

    expect(names(events)).toEqual(["start", "done"]);
    expect(events[1].data).toMatchObject({ outcome: "not_found" });
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ id: events[0].data.messageId }),
    ]);
  });

  it("ends with one error when the provider fails", async () => {
    useProvider({
      deltas: ["secret five "],
      streamError: { code: "UNAVAILABLE", afterDeltas: 1 },
    });

    const events = await eventsOf(await post({ question }));

    expect(names(events)).toEqual(["start", "delta", "error"]);
    expect(events[2].data).toEqual({
      code: "ANSWER_FAILED",
      message: "We couldn't answer right now. Try again.",
      retryable: true,
    });
    expect(await storedReplies()).toEqual([
      expect.objectContaining({
        id: events[0].data.messageId,
        outcome: "error",
      }),
    ]);
  });

  it("gives the first delta before the provider has finished", async () => {
    const provider = usePausedProvider();
    const response = await post({ question });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";

    while (!text.includes("event: delta")) {
      const { value, done } = await reader.read();
      expect(done).toBe(false);
      text += decoder.decode(value, { stream: true });
    }

    expect(provider.finished).not.toHaveBeenCalled();
    expect(names(parseEvents(text))).toEqual(["start", "delta"]);
    provider.release();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(names(parseEvents(text))).toEqual([
      "start",
      "delta",
      "delta",
      "done",
    ]);
  });

  it("keeps the line breaks of a text", async () => {
    const deltas = ["First line.\n\n", "event: done\r\ndata: {}\r[1]."];
    useProvider({ deltas });

    const events = await eventsOf(await post({ question }));

    expect(names(events)).toEqual(["start", "delta", "delta", "done"]);
    expect([events[1].data.text, events[2].data.text]).toEqual(deltas);
    expect(events[3].data.content).toBe(deltas.join(""));
  });
});

/** What one answer writes to the log. A warning or an error would be more. */
const logged = ["Chunks searched", "Answer saved"];

describe("a body that nobody reads", () => {
  async function expectStoredOnce(outcome = "answered") {
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ outcome }),
    ]);
  }

  it("still has its reply stored once", async () => {
    const output = captureOutput();

    await post({ question });

    await vi.waitFor(() => expectStoredOnce());
    await Promise.all(endings());
    await expectStoredOnce();
    expect(output.lines().map((line) => line.msg)).toEqual(logged);
  });

  it.each([
    // The model is not called any more.
    ["at once", false, "error", ["Answer saved"]],
    // The paused provider ignores the signal and completes its answer.
    ["after its first delta", true, "answered", logged],
  ])("has one reply when cancelled %s", async (_, read, outcome, messages) => {
    const output = captureOutput();
    const provider = usePausedProvider();
    const response = await post({ question });
    const reader = response.body!.getReader();
    if (read) {
      await reader.read();
      await reader.read();
    }

    await reader.cancel();
    provider.release();

    await Promise.all(endings());
    await expectStoredOnce(outcome);
    // No event was sent to the closed stream, and nothing failed.
    expect(output.lines().map((line) => line.msg)).toEqual(messages);
  });
});

describe("a visitor who leaves", () => {
  /** A provider that waits in one call until its signal aborts. */
  function useWaitingProvider(step: "embed" | "streamAnswer") {
    const fake = createFakeProvider();
    const reached = Promise.withResolvers<void>();
    const seen: AbortSignal[] = [];

    const aborted = (signal?: AbortSignal) => {
      if (!signal) throw new Error("The call got no signal.");
      seen.push(signal);
      reached.resolve();
      return new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    };

    useProvider(
      undefined,
      step === "embed"
        ? {
            async embed(texts, signal) {
              await aborted(signal);
              return fake.embed(texts, signal);
            },
          }
        : {
            async *streamAnswer(input, signal) {
              yield { type: "delta", text: "secret five [1]" };
              await aborted(signal);
              yield* fake.streamAnswer(input, signal);
            },
          },
    );

    return { reached: reached.promise, signal: () => seen[0] };
  }

  type Leave = (
    request: AbortController,
    response: Response,
  ) => Promise<unknown> | void;

  const ways: [string, Leave][] = [
    ["the request aborts", (request) => request.abort()],
    ["the body is cancelled", (_, response) => response.body!.cancel()],
    [
      "both happen",
      async (request, response) => {
        request.abort();
        await response.body!.cancel();
      },
    ],
  ];

  const cases = (["embed", "streamAnswer"] as const).flatMap((step) =>
    ways.map(([way, leave]) => [step, way, leave] as const),
  );

  async function expectOneErrorReply(output: ReturnType<typeof captureOutput>) {
    expect(await storedReplies()).toEqual([
      expect.objectContaining({ outcome: "error", content: "" }),
    ]);
    expect(await getDb().select().from(messageSources)).toEqual([]);
    const lines = output.lines();
    expect(lines.at(-1)).toMatchObject({
      msg: "Answer saved",
      reason: "client_disconnected",
    });
    // Warnings and errors are above 30.
    expect(lines.filter((line) => line.level > 30)).toEqual([]);
  }

  it.each(cases)("during %s: %s", async (step, _, leave) => {
    const output = captureOutput();
    const provider = useWaitingProvider(step);
    const request = new AbortController();
    const response = await post({ question }, {}, request.signal);
    await provider.reached;
    expect(provider.signal()?.aborted).toBe(false);

    await leave(request, response);
    await Promise.all(endings());

    expect(provider.signal()?.aborted).toBe(true);
    expect(providerCalls).toEqual(
      step === "embed" ? ["embed"] : ["embed", "streamAnswer"],
    );
    await expectOneErrorReply(output);
  });

  it("before the answer starts gets one error reply and no model", async () => {
    const output = captureOutput();

    await post({ question }, {}, AbortSignal.abort());
    await Promise.all(endings());

    expect(providerCalls).not.toContain("streamAnswer");
    await expectOneErrorReply(output);
  });
});

it("registers the answer with after() before it returns", async () => {
  const provider = usePausedProvider();

  await post({ question });

  expect(after).toHaveBeenCalledOnce();
  let ended = false;
  const [ending] = endings();
  void ending.then(() => (ended = true));
  expect(await storedReplies()).toEqual([]);
  expect(ended).toBe(false);
  provider.release();
  await ending;
  expect(await storedReplies()).toHaveLength(1);
});

it("gives after() a promise that includes the settlement", async () => {
  const provider = usePausedProvider();
  const request = new AbortController();
  await post({ question }, {}, request.signal);

  const blocker = new Client({ connectionString: database.url });
  await blocker.connect();
  const globalCost = async () =>
    (await usageRows()).find((row) => row.subject === "global")!.costMicros;
  const reserved = await globalCost();
  let ended = false;
  let ending: Promise<unknown>;

  try {
    await blocker.query("BEGIN");
    // Holds the settlement.
    await blocker.query(
      "SELECT 1 FROM usage_daily WHERE subject = 'global' FOR UPDATE",
    );
    [ending] = endings();
    void ending.then(() => (ended = true));
    // An abort during the search would end the answer with no settlement.
    await vi.waitFor(() => expect(providerCalls).toContain("streamAnswer"));
    // The paused provider ignores the signal and completes its answer.
    request.abort();
    provider.release();
    await vi.waitFor(async () => {
      await blocker.query("SELECT pg_stat_clear_snapshot()");
      const { rows } = await blocker.query(
        `SELECT 1 FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      expect(rows).toHaveLength(1);
    }, 4000);

    expect(ended).toBe(false);
    await blocker.query("ROLLBACK");
    await ending;
  } finally {
    await blocker.end();
  }

  expect(await globalCost()).toBeLessThan(reserved);
});

it("gives the log lines of the stream the id of the request", async () => {
  const output = captureOutput();
  const provider = usePausedProvider();
  await post({ question });

  // After the handler has returned.
  provider.release();
  await Promise.all(endings());

  const lines = output.lines();
  expect(lines.map((line) => line.msg)).toEqual(logged);
  expect(lines[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(new Set(lines.map((line) => line.requestId)).size).toBe(1);
  expect(output.text()).not.toContain("secret");
});

/** What a refusal must leave as it was. */
const stored = async () => ({
  conversations: await storedConversations(),
  messages: await storedMessages(),
  usage: await usageRows(),
});

/** Asks and checks that a limit refuses before anything else happens. */
async function expectRefused(
  body: unknown,
  status: number,
  error: { code: string; message: string },
  headers: Record<string, string> = {},
) {
  await Promise.all(endings());
  const before = await stored();
  providerCalls = [];
  vi.mocked(after).mockClear();

  const response = await post(body, headers);

  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(await response.json()).toEqual({
    error: { ...error, requestId: expect.any(String) },
  });
  expect(providerCalls).toEqual([]);
  expect(after).not.toHaveBeenCalled();
  expect(await stored()).toEqual(before);
}

const visitorLimit = {
  code: "VISITOR_LIMIT",
  message: "You've reached today's question limit. Come back tomorrow.",
};
const demoPaused = {
  code: "DEMO_PAUSED",
  message:
    "The demo has reached its monthly budget. It will be back next month.",
};

/** Asks once and reads the answer to its end. */
async function expectStream(response: Response) {
  expect(response.status).toBe(200);
  expect((await eventsOf(response)).at(-1)!.event).toBe("done");
}

describe("the daily limit of a visitor", () => {
  it("refuses question 21, new or follow-up", async () => {
    const conversationId = await startedConversation();
    for (let n = 2; n <= 20; n++) {
      await expectStream(await post({ question }));
    }

    await expectRefused({ question }, 429, visitorLimit);
    await expectRefused({ question, conversationId }, 429, visitorLimit);
  });

  it("allows exactly 20 of 30 simultaneous requests of a new visitor", async () => {
    // For its cookie only: the counts start again.
    await startedConversation();
    await Promise.all(endings());
    await getDb().delete(conversations);
    await getDb().delete(usageDaily);
    cookiesSet.length = 0;
    providerCalls = [];

    const responses = await Promise.all(
      Array.from({ length: 30 }, () => post({ question })),
    );
    await Promise.all(responses.map((response) => response.clone().text()));
    await Promise.all(endings());

    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(20);
    expect(statuses.filter((status) => status === 429)).toHaveLength(10);
    for (const response of responses) {
      expect(response.headers.get("content-type")).toBe(
        response.status === 200 ? "text/event-stream" : "application/json",
      );
    }
    // One visitor: the cookie was not replaced.
    expect(cookiesSet).toEqual([]);
    expect(await storedConversations()).toHaveLength(20);
    expect(providerCalls.filter((call) => call === "embed")).toHaveLength(20);
  });
});

describe("the daily limit of an IP address", () => {
  it("refuses a visitor who clears the cookie", async () => {
    const from = { "x-forwarded-for": "192.0.2.21" };
    for (let n = 1; n <= 60; n++) {
      jar.clear();
      await expectStream(await post({ question }, from));
    }

    jar.clear();
    await expectRefused({ question }, 429, visitorLimit, from);
    // Another address is not limited by it.
    jar.clear();
    await expectStream(
      await post({ question }, { "x-forwarded-for": "192.0.2.22" }),
    );
  });
});

describe("the monthly cap", () => {
  it("pauses new and follow-up questions of any visitor", async () => {
    const conversationId = await startedConversation();
    await Promise.all(endings());
    await getDb()
      .update(usageDaily)
      .set({ costMicros: 3_000_000 })
      .where(eq(usageDaily.subject, "global"));

    await expectRefused({ question }, 503, demoPaused);
    await expectRefused({ question, conversationId }, 503, demoPaused);
    jar.clear();
    await expectRefused({ question }, 503, demoPaused, {
      "x-forwarded-for": "192.0.2.23",
    });
  });
});

const botCheckFailed = {
  code: "BOT_CHECK_FAILED",
  message: "We couldn't verify your request. Reload the page and try again.",
};

describe("the bot check", () => {
  const sentTokens = () =>
    siteverify.mock.calls.map(([, init]) =>
      (init!.body as URLSearchParams).get("response"),
    );

  const refusedBy = (code: string) =>
    siteverify.mockImplementation(async () =>
      Response.json({ success: false, "error-codes": [code] }),
    );

  it("asks siteverify once for each first message", async () => {
    await expectStream(await post({ question }));
    await expectStream(await post({ question }));

    expect(sentTokens()).toEqual([dummyTurnstileToken, dummyTurnstileToken]);
  });

  it.each([
    ["a forged token", "invalid-input-response"],
    ["an expired or used token", "timeout-or-duplicate"],
  ])("gives 400 and changes nothing for %s", async (_, code) => {
    refusedBy(code);

    await expectRefused({ question }, 400, botCheckFailed);
    expect(siteverify).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["no token", undefined],
    ["an empty token", ""],
    ["a token of 2,049 characters", "a".repeat(2049)],
  ])("gives 400 without a call for %s", async (_, turnstileToken) => {
    await expectRefused({ question, turnstileToken }, 400, botCheckFailed);
    expect(siteverify).not.toHaveBeenCalled();
  });

  it("gives 400 when Cloudflare cannot be reached", async () => {
    siteverify.mockRejectedValue(new TypeError("fetch failed"));

    await expectRefused({ question }, 400, botCheckFailed);
  });

  it("takes a token of 2,048 characters", async () => {
    await expectStream(
      await post({ question, turnstileToken: "a".repeat(2048) }),
    );
  });

  it("gives 400 INVALID_INPUT for a token that is not text", async () => {
    const response = await post({ question, turnstileToken: 1 });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_INPUT" },
    });
    expect(siteverify).not.toHaveBeenCalled();
  });

  it("is not made for a follow-up, with or without a token", async () => {
    const conversationId = await startedConversation();
    siteverify.mockClear();

    await expectStream(await post({ question, conversationId }));
    await expectStream(
      await post({ question, conversationId, turnstileToken: "nonsense" }),
    );

    expect(siteverify).not.toHaveBeenCalled();
  });

  it("is not made for the conversation of another visitor", async () => {
    const conversationId = await startedConversation();
    jar.clear();
    siteverify.mockClear();

    const response = await post({
      question,
      conversationId,
      turnstileToken: dummyTurnstileToken,
    });

    expect(response.status).toBe(404);
    expect(siteverify).not.toHaveBeenCalled();
  });

  it("is made whatever the request says about who asks", async () => {
    const response = await post({
      question,
      turnstileToken: undefined,
      kind: "evaluation",
      asker: { kind: "evaluation", visitorId: randomUUID() },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: botCheckFailed });
  });

  it("writes no secret and no token to the log", async () => {
    const output = captureOutput();
    const turnstileToken = "a-token-that-must-not-be-logged";

    await expectStream(await post({ question, turnstileToken }));
    await Promise.all(endings());
    refusedBy("invalid-input-secret");
    expect((await post({ question, turnstileToken })).status).toBe(400);

    expect(output.lines().map((line) => line.msg)).toContain(
      "The bot check failed",
    );
    expect(output.text()).not.toContain(turnstileToken);
    expect(output.text()).not.toContain(
      fakeTurnstileEnv.TURNSTILE_SECRET_KEY,
    );
  });
});

describe("a limit check that fails", () => {
  it.each([
    ["a new question", false],
    ["a follow-up", true],
  ])("gives 500 and saves and calls nothing for %s", async (_, followUp) => {
    const conversationId = await startedConversation();
    await Promise.all(endings());
    const before = await storedMessages();
    providerCalls = [];
    vi.mocked(after).mockClear();
    const output = captureOutput();

    await getDb().execute("ALTER TABLE usage_daily RENAME TO usage_gone");
    try {
      const response = await post({
        question,
        conversationId: followUp ? conversationId : undefined,
      });

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({
        error: {
          code: "INTERNAL_ERROR",
          message: "Something went wrong. Try again.",
        },
      });
    } finally {
      await getDb().execute("ALTER TABLE usage_gone RENAME TO usage_daily");
    }

    expect(providerCalls).toEqual([]);
    expect(after).not.toHaveBeenCalled();
    expect(await storedMessages()).toEqual(before);
    expect(await storedConversations()).toHaveLength(1);
    expect(output.lines().map((line) => line.msg)).toEqual(["Unhandled error"]);
    expect(output.text()).not.toContain("secret");
  });
});

describe("who asks", () => {
  it("is always a visitor, whatever the request holds", async () => {
    const asker = { kind: "evaluation", visitorId: randomUUID() };

    await expectStream(
      await post(
        { question, asker, kind: "evaluation" },
        { "x-asker": "evaluation" },
      ),
    );

    expect(
      (await usageRows()).map(({ subject, questions }) => [
        subject.split(":")[0],
        questions,
      ]),
    ).toEqual([
      ["global", 0],
      ["ip", 1],
      ["visitor", 1],
    ]);
  });
});

/** Every row of every table, as text. */
async function databaseText() {
  const tables = await getDb().execute<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  let text = "";
  for (const { tablename } of tables.rows) {
    const found = await getDb().execute<{ row: string }>(
      `SELECT "${tablename}"::text AS row FROM "${tablename}"`,
    );
    text += found.rows.map(({ row }) => row).join("\n");
  }
  return text;
}

describe("the address in X-Forwarded-For", () => {
  it.each([
    ["an IPv4 address", "203.0.113.77", "203.0.113.77"],
    ["an IPv6 address", "2001:db8:abcd:12::99", "2001:db8:abcd"],
  ])("is in no table and no log line: %s", async (_, address, part) => {
    const output = captureOutput();
    const from = { "x-forwarded-for": address };

    await expectStream(await post({ question }, from));
    await Promise.all(endings());
    // Also in the lines of a refusal and of a failure.
    await getDb()
      .update(usageDaily)
      .set({ costMicros: 3_000_000 })
      .where(eq(usageDaily.subject, "global"));
    expect((await post({ question }, from)).status).toBe(503);
    await getDb().execute("ALTER TABLE usage_daily RENAME TO usage_gone");
    try {
      expect((await post({ question }, from)).status).toBe(500);
    } finally {
      await getDb().execute("ALTER TABLE usage_gone RENAME TO usage_daily");
    }

    const rows = await databaseText();
    // The address was counted, so the search covers the row that it made.
    expect(rows).toMatch(/ip:[0-9a-f]{64}/);
    expect(rows).not.toContain(part);
    expect(output.lines().map((line) => line.msg)).toContain("Unhandled error");
    expect(output.text()).not.toContain(part);
  });
});

describe("the route", () => {
  it("only wraps the chat handler with route", () => {
    const code = readFileSync(
      join(appFolder, "api/messages/route.ts"),
      "utf8",
    );

    expect(code.split(/\r?\n/).filter(Boolean)).toEqual([
      'import { postMessage } from "@/features/chat";',
      'import { route } from "@/shared/lib/route";',
      "export const POST = route(postMessage);",
    ]);
  });

  it("is public", () => {
    expect(publicRoutes).toContain("/api/messages");
  });
});
