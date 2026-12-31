import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  askQuestion,
  type AnswerUpdate,
  type MessageRequest,
} from "./ask-question";

const conversationId = "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11";
const messageId = "9d2c6c3a-1b7e-4f0a-8d0e-5a4b3c2d1e0f";
const question = "my secret question";

const block = (name: string, data: object) =>
  `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const startBlock = block("start", { conversationId, messageId });
const deltaBlock = block("delta", { text: "my secret answer" });
const doneData = {
  outcome: "not_found",
  content: "my secret answer",
  sources: [],
};
const doneBlock = block("done", doneData);
const errorData = {
  code: "ANSWER_FAILED",
  message: "We couldn't answer right now. Try again.",
  retryable: true,
};

const start = { type: "start", conversationId, messageId };
const delta = { type: "delta", text: "my secret answer" };
const done = { type: "done", ...doneData };
const lost = { type: "connection-lost" };
const aborted = { type: "aborted" };

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A response of events that stays open until `close` or `error`. */
function openStream(...blocks: string[]) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
    },
    cancel,
  });
  const send = (text: string) =>
    controller.enqueue(new TextEncoder().encode(text));
  for (const text of blocks) send(text);

  return {
    response: new Response(body, {
      headers: { "Content-Type": "text/event-stream" },
    }),
    controller,
    cancel,
  };
}

function closedStream(...blocks: string[]): Response {
  const stream = openStream(...blocks);
  stream.controller.close();
  return stream.response;
}

async function updatesOf(
  request: MessageRequest = { question },
  signal = new AbortController().signal,
) {
  const updates: AnswerUpdate[] = [];
  for await (const update of askQuestion(request, signal)) {
    updates.push(update);
  }
  return updates;
}

describe("the request of a question", () => {
  const sent = async (request: MessageRequest) => {
    fetchMock.mockResolvedValue(closedStream(doneBlock));
    await updatesOf(request);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    return { url, init: init!, body: JSON.parse(init!.body as string) };
  };

  it("posts the question as JSON", async () => {
    const { url, init, body } = await sent({ question });

    expect(url).toBe("/api/messages");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(body).toStrictEqual({ question });
  });

  it("carries the conversation and the token when given", async () => {
    const request = { question, conversationId, turnstileToken: "token" };

    expect((await sent(request)).body).toStrictEqual(request);
  });

  it("leaves out what is undefined", async () => {
    const request = {
      question,
      conversationId: undefined,
      turnstileToken: undefined,
    };

    expect((await sent(request)).body).toStrictEqual({ question });
  });
});

describe("the answer stream", () => {
  it("gives its events up to done", async () => {
    fetchMock.mockResolvedValue(
      closedStream(startBlock, deltaBlock, doneBlock),
    );

    expect(await updatesOf()).toEqual([start, delta, done]);
  });

  it("gives its events up to error", async () => {
    fetchMock.mockResolvedValue(
      closedStream(startBlock, block("error", errorData)),
    );

    expect(await updatesOf()).toEqual([
      start,
      { type: "error", ...errorData },
    ]);
  });

  it.each([
    ["done", doneBlock],
    ["error", block("error", errorData)],
  ])("is left after %s, even if it breaks", async (type, last) => {
    const stream = openStream(last, deltaBlock);
    fetchMock.mockResolvedValue(stream.response);

    expect((await updatesOf()).map((update) => update.type)).toEqual([type]);
    expect(stream.cancel).toHaveBeenCalledOnce();
  });
});

describe("a lost connection", () => {
  it("is a fetch that rejects", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    expect(await updatesOf()).toEqual([lost]);
  });

  it("is a stream that closes before the end", async () => {
    fetchMock.mockResolvedValue(closedStream(startBlock, deltaBlock));

    expect(await updatesOf()).toEqual([start, delta, lost]);
  });

  it("is a stream that throws before the end", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(new TextEncoder().encode(startBlock));
        } else {
          controller.error(new TypeError("network error"));
        }
      },
    });
    fetchMock.mockResolvedValue(new Response(body));

    expect(await updatesOf()).toEqual([start, lost]);
  });

  it("is a response without a body", async () => {
    fetchMock.mockResolvedValue(new Response(null));

    expect(await updatesOf()).toEqual([lost]);
  });

  it("is an event with unreadable data, which ends the request", async () => {
    const stream = openStream(startBlock, "event: delta\ndata: {\n\n");
    fetchMock.mockResolvedValue(stream.response);

    expect(await updatesOf()).toEqual([start, lost]);
    expect(stream.cancel).toHaveBeenCalledOnce();
  });
});

describe("an aborted request", () => {
  /** As `fetch` does: the signal rejects the call, or breaks the body. */
  const followSignal = (...blocks: string[]) => {
    fetchMock.mockImplementation(async (_, init) => {
      const signal = init!.signal!;
      signal.throwIfAborted();
      const stream = openStream(...blocks);
      signal.addEventListener("abort", () =>
        stream.controller.error(signal.reason),
      );
      return stream.response;
    });
  };

  it("is reported when aborted before it starts", async () => {
    followSignal();

    expect(await updatesOf({ question }, AbortSignal.abort())).toEqual([
      aborted,
    ]);
  });

  it("is reported while the response is awaited", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () =>
            reject(init!.signal!.reason),
          );
        }),
    );

    const updates = updatesOf({ question }, controller.signal);
    controller.abort();

    expect(await updates).toEqual([aborted]);
  });

  it("is reported while the stream is read", async () => {
    followSignal(startBlock);
    const controller = new AbortController();
    const updates = askQuestion({ question }, controller.signal);

    expect((await updates.next()).value).toEqual(start);
    const next = updates.next();
    controller.abort();

    expect((await next).value).toEqual(aborted);
    expect((await updates.next()).done).toBe(true);
  });

  it("gives no more events that had already arrived", async () => {
    fetchMock.mockResolvedValue(closedStream(startBlock, doneBlock));
    const controller = new AbortController();
    const updates = askQuestion({ question }, controller.signal);

    await updates.next();
    controller.abort();

    expect((await updates.next()).value).toEqual(aborted);
    expect((await updates.next()).done).toBe(true);
  });

  it("is reported while an error response is read", async () => {
    const controller = new AbortController();
    const response = new Response(null, { status: 502 });
    vi.spyOn(response, "json").mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });
    fetchMock.mockResolvedValue(response);

    expect(await updatesOf({ question }, controller.signal)).toEqual([aborted]);
  });
});

describe("an error before the stream", () => {
  it.each<[string, number]>([
    ["INVALID_INPUT", 400],
    ["BOT_CHECK_FAILED", 400],
    ["NOT_FOUND", 404],
    ["VISITOR_LIMIT", 429],
    ["DEMO_PAUSED", 503],
    ["INTERNAL_ERROR", 500],
  ])("is returned with its code %s and message", async (code, status) => {
    const message = `The message of ${code}.`;
    fetchMock.mockResolvedValue(
      Response.json(
        { error: { code, message, requestId: "r" } },
        { status },
      ),
    );

    expect(await updatesOf()).toEqual([{ type: "refused", code, message }]);
  });

  it.each<[string, string]>([
    ["an HTML page", "<html><body>Bad Gateway</body></html>"],
    ["an empty body", ""],
    ["other JSON", '{"message":"Bad Gateway"}'],
    ["an error without a message", '{"error":{"code":"NOT_FOUND"}}'],
  ])("is a general failure for %s", async (_, body) => {
    fetchMock.mockResolvedValue(new Response(body, { status: 502 }));

    expect(await updatesOf()).toEqual([{ type: "failed" }]);
  });
});

describe("the question and the answer", () => {
  const methods = ["log", "info", "warn", "error", "debug", "trace"] as const;

  it.each<[string, () => Promise<Response>]>([
    ["an answer", async () => closedStream(deltaBlock, doneBlock)],
    ["a lost stream", async () => closedStream(deltaBlock)],
    [
      "unreadable data",
      async () => closedStream("event: delta\ndata: my secret answer\n\n"),
    ],
    ["a failed request", async () => Promise.reject(new TypeError(question))],
    ["a failed response", async () => new Response(question, { status: 502 })],
  ])("are not written to the console for %s", async (_, answer) => {
    const spies = methods.map((method) => vi.spyOn(console, method));
    fetchMock.mockImplementation(answer);

    await updatesOf();

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
