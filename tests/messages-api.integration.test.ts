import { asc } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "next/server";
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
} from "@/shared/db/schema";

import { fakeAdminEnv } from "./support/admin-env";
import { appFolder, publicRoutes } from "./support/app-routes";
import { createTestDatabase } from "./support/database";
import { closePool } from "./support/pool";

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
  // Empty counts as unset, so that the defaults apply.
  vi.stubEnv("RETRIEVAL_TOP_K", "");
  vi.stubEnv("RETRIEVAL_MIN_SIMILARITY", "");
  vi.clearAllMocks();
  jar.clear();
  cookiesSet.length = 0;
  providerCalls = [];
  useProvider();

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

function post(
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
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
