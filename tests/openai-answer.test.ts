import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createOpenAiProvider,
  type AiErrorCode,
  type AnswerEvent,
  type AnswerInput,
  type AnswerModel,
  type OpenAiProviderOptions,
} from "@/shared/ai";

// The transport is always a stub or a local server: nothing reaches OpenAI.

const apiKey = "sk-test-0123456789";

const input: AnswerInput = {
  instructions: "Secret instructions about Maria.",
  messages: [
    { role: "user", content: "What is the refund policy for Maria?" },
    { role: "assistant", content: "Maria, which product?" },
    { role: "user", content: "The blue kettle." },
  ],
  maxOutputTokens: 400,
};

let output: string;

beforeEach(() => {
  output = "";
  const capture = (chunk: unknown) => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  for (const method of ["log", "debug", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      output += args.map((arg) => JSON.stringify(arg)).join(" ");
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const logged = () =>
  output
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

type Event = { type: string } & Record<string, unknown>;

/** One server-sent event, as OpenAI writes them. */
const sse = (event: Event) =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

const textDelta = (delta: string): Event => ({
  type: "response.output_text.delta",
  delta,
});
const usage = { input_tokens: 21, output_tokens: 7, total_tokens: 28 };
const completed: Event = { type: "response.completed", response: { usage } };
const incomplete = (reason: string): Event => ({
  type: "response.incomplete",
  response: { incomplete_details: { reason }, usage },
});
const responseFailed = (code: string | null): Event => ({
  type: "response.failed",
  response: { error: code === null ? null : { code, message: "nope" } },
});

type Call = {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
  signal: AbortSignal;
  /** Whether the response body was cancelled. */
  cancelled: boolean;
};

/**
 * A response body that sends the events. It then ends, stays open without a
 * word ("stall"), or fails as a lost connection does ("lost").
 */
function sseBody(
  chunks: string[],
  then: "end" | "stall" | "lost",
  cancel: () => void,
) {
  const encoder = new TextEncoder();
  let next = 0;

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < chunks.length) {
        controller.enqueue(encoder.encode(chunks[next++]));
      } else if (then === "end") {
        controller.close();
      } else if (then === "lost") {
        controller.error(new TypeError("terminated"));
      } else {
        return new Promise<void>(() => {});
      }
    },
    cancel,
  });
}

/** A transport that records each request and answers it with `reply`. */
function stub(reply: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = (url, init) => {
    const call: Call = {
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
      signal: init!.signal!,
      cancelled: false,
    };
    calls.push(call);

    return new Promise((resolve, reject) => {
      call.signal.addEventListener("abort", () => reject(call.signal.reason));
      Promise.resolve()
        .then(() => reply(call))
        .then(resolve, reject);
    });
  };

  return { calls, fetch };
}

function streaming(
  events: (Event | string)[],
  then: "end" | "stall" | "lost" = "end",
) {
  return stub((call) => {
    const chunks = events.map((e) => (typeof e === "string" ? e : sse(e)));
    const body = sseBody(chunks, then, () => (call.cancelled = true));

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream",
        "x-request-id": "req_123",
      },
    });
  });
}

const httpError = (status: number, error: Record<string, unknown> = {}) =>
  stub(() =>
    Response.json(
      { error: { message: "nope", ...error } },
      { status, headers: { "x-request-id": "req_123" } },
    ),
  );

function provider(
  fetch: typeof globalThis.fetch,
  options: Partial<OpenAiProviderOptions> = {},
) {
  return createOpenAiProvider({
    apiKey,
    models: { embedding: "text-embedding-3-small", answer: "gpt-6-luna" },
    reasoningEffort: "none",
    fetch,
    ...options,
  });
}

async function read(events: AsyncIterable<AnswerEvent>) {
  const all: AnswerEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

const answer = (
  fetch: typeof globalThis.fetch,
  signal?: AbortSignal,
  options?: Partial<OpenAiProviderOptions>,
) => read(provider(fetch, options).streamAnswer(input, signal));

const delta = (text: string) => ({ type: "delta", text });
const failed = (code: AiErrorCode) => ({ type: "failed", code });
const done = {
  type: "completed",
  usage: { inputTokens: 21, outputTokens: 7 },
};

/** Nothing that was sent or answered, and no part of the key. */
function expectNoContentInLog() {
  for (const text of ["Maria", "kettle", "Hello", "nope", apiKey.slice(0, 8)]) {
    expect(output).not.toContain(text);
  }
}

describe("the answer request", () => {
  it("uses the Responses API with streaming and without storage", async () => {
    const { calls, fetch } = streaming([completed]);

    await answer(fetch);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.openai.com/v1/responses");
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    expect(calls[0].body).toEqual({
      model: "gpt-6-luna",
      reasoning: { effort: "none" },
      instructions: input.instructions,
      input: input.messages,
      max_output_tokens: 400,
      stream: true,
      store: false,
    });
  });

  it("sends the configured model and reasoning effort", async () => {
    const { calls, fetch } = streaming([completed]);

    await answer(fetch, undefined, {
      // The price table has one answer model, so another one is made up.
      models: {
        embedding: "text-embedding-3-small",
        answer: "another-model" as AnswerModel,
      },
      reasoningEffort: "high",
    });

    expect(calls[0].body).toMatchObject({
      model: "another-model",
      reasoning: { effort: "high" },
    });
  });

  it("keeps the instructions out of the messages", async () => {
    const { calls, fetch } = streaming([completed]);

    await answer(fetch);

    expect(calls[0].body.instructions).toBe(input.instructions);
    expect(JSON.stringify(calls[0].body.input)).not.toContain(
      input.instructions,
    );
    expect(calls[0].body.input).toHaveLength(input.messages.length);
  });
});

describe("a streamed answer", () => {
  it("gives the text in order, then one completed event with usage", async () => {
    const { fetch } = streaming([
      { type: "response.created", response: {} },
      textDelta("Hello"),
      textDelta(", "),
      textDelta(""),
      textDelta("world"),
      { type: "response.output_text.done", text: "Hello, world" },
      completed,
      textDelta("too late"),
      completed,
    ]);

    expect(await answer(fetch)).toEqual([
      delta("Hello"),
      delta(", "),
      delta("world"),
      done,
    ]);
    expect(output).toBe("");
  });

  it("is completed, with a warning, when cut off after some text", async () => {
    const { fetch } = streaming([
      textDelta("Hello"),
      incomplete("max_output_tokens"),
    ]);

    expect(await answer(fetch)).toEqual([delta("Hello"), done]);
    expect(logged()).toEqual([
      expect.objectContaining({
        level: 40,
        providerRequestId: "req_123",
        outputTokens: 7,
      }),
    ]);
    expectNoContentInLog();
  });

  it.each<[string, Event[], AnswerEvent[]]>([
    [
      "cut off before any text",
      [incomplete("max_output_tokens")],
      [] as AnswerEvent[],
    ],
    ["stopped by the content filter", [incomplete("content_filter")], []],
    [
      "stopped by the content filter after some text",
      [textDelta("Hello"), incomplete("content_filter")],
      [{ type: "delta", text: "Hello" }],
    ],
    [
      "incomplete for another reason",
      [textDelta("Hello"), incomplete("max_messages")],
      [{ type: "delta", text: "Hello" }],
    ],
  ])("fails when %s", async (_, events, deltas) => {
    const { fetch } = streaming(events);

    expect(await answer(fetch)).toEqual([
      ...deltas,
      failed("INVALID_REQUEST"),
    ]);
    expect(logged()).toMatchObject([
      { code: "INVALID_REQUEST", providerRequestId: "req_123" },
    ]);
    expectNoContentInLog();
  });

  it("is completed without text when the model refuses", async () => {
    const { fetch } = streaming([
      { type: "response.refusal.delta", delta: "I cannot help with that." },
      { type: "response.refusal.done", refusal: "I cannot help with that." },
      completed,
    ]);

    expect(await answer(fetch)).toEqual([done]);
    expect(output).toBe("");
  });
});

type Stub = ReturnType<typeof stub>;
type Case = [
  name: string,
  transport: () => Stub,
  code: AiErrorCode,
  deltas?: string[],
];

/** An `error` event, after some text. */
const errorEvent = (
  code: string,
  expected: AiErrorCode,
  form: "named" | "unnamed" = "named",
): Case => {
  const event = { type: "error", code, message: "nope", param: null };
  const chunk =
    form === "named" ? sse(event) : `data: ${JSON.stringify(event)}\n\n`;

  return [
    `an ${form} error event with ${code}`,
    () => streaming([textDelta("Hello"), chunk]),
    expected,
    ["Hello"],
  ];
};

const failedResponse = (code: string | null, expected: AiErrorCode): Case => [
  `a failed response with ${code}`,
  () => streaming([textDelta("Hello"), responseFailed(code)]),
  expected,
  ["Hello"],
];

describe("a failed answer", () => {
  it.each<Case>([
    ["a 400", () => httpError(400), "INVALID_REQUEST"],
    ["a 401", () => httpError(401), "INVALID_REQUEST"],
    ["a 408", () => httpError(408), "TIMEOUT"],
    ["a 429", () => httpError(429), "RATE_LIMITED"],
    [
      "a quota 429",
      () => httpError(429, { code: "insufficient_quota" }),
      "QUOTA_EXHAUSTED",
    ],
    ["a 500", () => httpError(500), "UNAVAILABLE"],
    [
      "a network failure",
      () =>
        stub(() => {
          throw new TypeError("fetch failed");
        }),
      "UNAVAILABLE",
    ],
    errorEvent("insufficient_quota", "QUOTA_EXHAUSTED"),
    errorEvent("rate_limit_exceeded", "RATE_LIMITED"),
    errorEvent("server_error", "UNAVAILABLE"),
    errorEvent("invalid_prompt", "INVALID_REQUEST"),
    errorEvent("context_length_exceeded", "INVALID_REQUEST"),
    errorEvent("vector_store_timeout", "TIMEOUT"),
    errorEvent("something_new", "UNAVAILABLE"),
    errorEvent("rate_limit_exceeded", "RATE_LIMITED", "unnamed"),
    errorEvent("invalid_prompt", "INVALID_REQUEST", "unnamed"),
    [
      "an error event that nests its error",
      () =>
        streaming([
          `event: error\ndata: ${JSON.stringify({
            error: { type: "insufficient_quota", message: "nope" },
          })}\n\n`,
        ]),
      "QUOTA_EXHAUSTED",
    ],
    failedResponse("server_error", "UNAVAILABLE"),
    failedResponse("rate_limit_exceeded", "RATE_LIMITED"),
    failedResponse("invalid_prompt", "INVALID_REQUEST"),
    failedResponse(null, "UNAVAILABLE"),
    [
      "a completed response without usage",
      () =>
        streaming([
          textDelta("Hello"),
          { type: "response.completed", response: {} },
        ]),
      "INVALID_REQUEST",
      ["Hello"],
    ],
    [
      "a completed event without a response",
      () => streaming([{ type: "response.completed" }]),
      "INVALID_REQUEST",
    ],
    [
      "a cut-off response without usage",
      () =>
        streaming([
          textDelta("Hello"),
          {
            type: "response.incomplete",
            response: { incomplete_details: { reason: "max_output_tokens" } },
          },
        ]),
      "INVALID_REQUEST",
      ["Hello"],
    ],
    [
      "a delta that is not text",
      () => streaming([{ type: "response.output_text.delta", delta: 1 }]),
      "INVALID_REQUEST",
    ],
    [
      "a stream that ends with no final event",
      () => streaming([textDelta("Hello")]),
      "UNAVAILABLE",
      ["Hello"],
    ],
    [
      "a connection lost in the stream",
      () => streaming([textDelta("Hello")], "lost"),
      "UNAVAILABLE",
      ["Hello"],
    ],
    [
      "an event that is not JSON",
      () => streaming(["data: {Maria\n\n"]),
      "UNAVAILABLE",
    ],
  ])(
    "gives one failed event, without a retry: %s",
    async (_, transport, code, deltas = []) => {
      const { calls, fetch } = transport();

      expect(await answer(fetch)).toEqual([...deltas.map(delta), failed(code)]);
      expect(calls).toHaveLength(1);
      expect(logged()).toMatchObject([{ code, msg: "AI provider call failed" }]);
      expectNoContentInLog();
    },
  );

  it("is logged with the status, provider code and request id", async () => {
    const { fetch } = httpError(401, { code: "invalid_api_key" });

    await answer(fetch);

    expect(logged()).toEqual([
      expect.objectContaining({
        status: 401,
        providerCode: "invalid_api_key",
        providerRequestId: "req_123",
      }),
    ]);
  });

  it("is logged with the request id when it fails in the stream", async () => {
    const { fetch } = streaming([responseFailed("server_error")]);

    await answer(fetch);

    expect(logged()).toMatchObject([
      { providerCode: "server_error", providerRequestId: "req_123" },
    ]);
  });
});

describe("the answer time limit", () => {
  it.each([
    ["after some text", [textDelta("Hello")], ["Hello"]],
    ["before any event", [], []],
  ])("is 60 seconds: a stall %s", async (_, events, deltas) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { calls, fetch } = streaming(events, "stall");
    const finished = vi.fn();
    const result = answer(fetch);
    void result.then(finished);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(finished).not.toHaveBeenCalled();
    expect(calls[0].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await result).toEqual([...deltas.map(delta), failed("TIMEOUT")]);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls).toHaveLength(1);
    expect(logged()).toMatchObject([{ code: "TIMEOUT" }]);
  });

  it("starts with the request, when no response arrives", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { calls, fetch } = stub(() => new Promise<never>(() => {}));
    const result = answer(fetch);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await result).toEqual([failed("TIMEOUT")]);
    expect(calls[0].signal.aborted).toBe(true);
  });

  it("leaves no timer behind a finished answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    await answer(streaming([completed]).fetch);

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the caller's signal", () => {
  it.each([
    { reason: undefined, code: "UNAVAILABLE" },
    { reason: new DOMException("late", "TimeoutError"), code: "TIMEOUT" },
  ] as const)("sends nothing when already aborted: $code", async (row) => {
    const { calls, fetch } = streaming([completed]);

    expect(await answer(fetch, AbortSignal.abort(row.reason))).toEqual([
      failed(row.code),
    ]);
    expect(calls).toHaveLength(0);
    expect(output).toBe("");
  });

  it("stops the request and every later delta", async () => {
    const controller = new AbortController();
    // All in one chunk, so that the later events are already received.
    const { calls, fetch } = streaming([
      sse(textDelta("Hello")) + sse(textDelta("again")) + sse(completed),
    ]);
    const events: AnswerEvent[] = [];

    for await (const event of provider(fetch).streamAnswer(
      input,
      controller.signal,
    )) {
      events.push(event);
      controller.abort();
    }

    expect(events).toEqual([delta("Hello"), failed("UNAVAILABLE")]);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls).toHaveLength(1);
    expect(output).toBe("");
  });

  it("ends a wait for the next event", async () => {
    const controller = new AbortController();
    const { calls, fetch } = streaming([textDelta("Hello")], "stall");
    const result = answer(fetch, controller.signal);

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort(new DOMException("late", "TimeoutError"));

    expect(await result).toEqual([delta("Hello"), failed("TIMEOUT")]);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[0].cancelled).toBe(true);
    expect(output).toBe("");
  });

  it("is not logged when it aborts before the response", async () => {
    const controller = new AbortController();
    const { calls, fetch } = stub(() => {
      controller.abort();
      return new Promise<never>(() => {});
    });

    expect(await answer(fetch, controller.signal)).toEqual([
      failed("UNAVAILABLE"),
    ]);
    expect(calls[0].signal.aborted).toBe(true);
    expect(output).toBe("");
  });
});

describe("a caller that stops reading", () => {
  it("stops the request", async () => {
    const { calls, fetch } = streaming([textDelta("Hello")], "stall");

    for await (const event of provider(fetch).streamAnswer(input)) {
      expect(event).toEqual(delta("Hello"));
      expect(calls[0].signal.aborted).toBe(false);
      break;
    }

    expect(calls[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(calls[0].cancelled).toBe(true));
    expect(output).toBe("");
  });
});

describe("against a server", () => {
  let server: Server;

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** The real transport, sent to a local server that never ends its answer. */
  async function serve() {
    const closed = vi.fn();
    server = createServer((_, response: ServerResponse) => {
      response.on("close", closed);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sse(textDelta("Hello")));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;
    const fetch: typeof globalThis.fetch = (_, init) =>
      globalThis.fetch(`http://127.0.0.1:${port}`, init);

    return { closed, fetch };
  }

  it("closes the connection on an abort", async () => {
    const { closed, fetch } = await serve();
    const controller = new AbortController();
    const events: AnswerEvent[] = [];

    for await (const event of provider(fetch).streamAnswer(
      input,
      controller.signal,
    )) {
      events.push(event);
      controller.abort();
    }

    expect(events).toEqual([delta("Hello"), failed("UNAVAILABLE")]);
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it("closes the connection when the caller stops reading", async () => {
    const { closed, fetch } = await serve();

    for await (const event of provider(fetch).streamAnswer(input)) {
      if (event.type === "delta") break;
    }

    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });

  it("closes the connection at the time limit", async () => {
    const { closed, fetch } = await serve();

    expect(
      await answer(fetch, undefined, { limits: { answerMs: 300 } }),
    ).toEqual([delta("Hello"), failed("TIMEOUT")]);
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
  });
});
