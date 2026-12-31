// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { Activity, StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { err, ok } from "@/shared/lib/result";

import type { MessageRequest } from "./ask-question";
import { chatTexts } from "./chat-texts";
import { type GetToken, useChat } from "./use-chat";

const conversationId = "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11";
const messageId = "9d2c6c3a-1b7e-4f0a-8d0e-5a4b3c2d1e0f";
const question = "Can I return used shoes?";

const block = (name: string, data: object) =>
  `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const startBlock = block("start", { conversationId, messageId });
const deltaBlock = block("delta", { text: "No" });
const doneBlock = block("done", {
  outcome: "answered",
  content: "No [1].",
  sources: [],
});
const errorBlock = block("error", {
  code: "ANSWER_FAILED",
  message: "We couldn't answer right now. Try again.",
  retryable: true,
});

/** One request, answered by the test. It breaks on abort, as `fetch` does. */
type Call = {
  body: MessageRequest;
  signal: AbortSignal;
  refuse: (code: string, status: number) => Promise<void>;
  /** Sends events. The first call opens the response. */
  send: (...blocks: string[]) => Promise<void>;
  /** Breaks the connection. */
  drop: () => Promise<void>;
};

let calls: Call[];
let tokens: number;
const getToken = vi.fn<GetToken>();
const fetchMock = vi.fn<typeof fetch>();

const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function answerLater(_: unknown, init?: RequestInit) {
  const signal = init!.signal!;
  let respond!: (response: Response) => void;
  let fail!: (error: unknown) => void;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const response = new Promise<Response>((resolve, reject) => {
    respond = resolve;
    fail = reject;
  });
  const breakOff = (error: unknown) =>
    stream ? stream.error(error) : fail(error);
  signal.addEventListener("abort", () => breakOff(signal.reason));

  calls.push({
    body: JSON.parse(init!.body as string),
    signal,
    refuse: async (code, status) => {
      respond(
        Response.json({ error: { code, message: code } }, { status }),
      );
      await pass();
    },
    send: async (...blocks) => {
      if (!stream) {
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            stream = controller;
          },
        });
        respond(new Response(body));
      }
      for (const text of blocks) {
        stream!.enqueue(new TextEncoder().encode(text));
      }
      await pass();
    },
    drop: async () => {
      breakOff(new TypeError("network"));
      await pass();
    },
  });
  return response;
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  tokens = 0;
  getToken.mockImplementation(async () => ok(`token-${++tokens}`));
  fetchMock.mockImplementation(answerLater);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getToken.mockReset();
  fetchMock.mockReset();
});

function show(wrapper?: (props: { children: ReactNode }) => ReactNode) {
  const { result, unmount, rerender } = renderHook(() => useChat(getToken), {
    wrapper,
  });
  const chat = () => result.current;
  const latest = () => chat().state.exchanges.at(-1);

  const send = async (text = question) => {
    let sent!: boolean;
    await act(async () => {
      sent = chat().send(text);
    });
    return sent;
  };
  const retry = () => act(async () => chat().retry());
  const stop = () => act(async () => chat().stop());

  return { chat, latest, send, retry, stop, unmount, rerender };
}

/** A token that the test gives when it wants. */
function tokenLater() {
  let give!: () => Promise<void>;
  getToken.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        give = async () => {
          resolve(ok("late-token"));
          await pass();
        };
      }),
  );
  return () => give();
}

describe("sending", () => {
  it("shows the answer as it arrives", async () => {
    const { latest, send } = show();

    expect(await send(`  ${question}  `)).toBe(true);
    expect(latest()).toMatchObject({ question, status: "searching" });

    await calls[0].send(startBlock, deltaBlock);
    expect(latest()).toMatchObject({ status: "streaming", text: "No" });

    await calls[0].send(doneBlock);
    expect(latest()).toMatchObject({ status: "answered", text: "No [1]." });
    expect(calls[0].body.question).toBe(question);
  });

  it("makes one request for two calls in the same tick", async () => {
    const { chat } = show();
    const sent: boolean[] = [];

    await act(async () => {
      const { send } = chat();
      sent.push(send(question), send("Another one?"));
    });

    expect(sent).toEqual([true, false]);
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    expect(chat().state.exchanges).toHaveLength(1);
  });

  it.each(["for the token", "for the answer"])(
    "does nothing while a request waits %s, and queues nothing",
    async (wait) => {
      const give = wait === "for the token" ? tokenLater() : undefined;
      const { chat, send, retry } = show();
      await send();

      expect(await send("Another one?")).toBe(false);
      await retry();
      await give?.();
      await calls[0].send(startBlock, doneBlock);
      await pass(10_000);

      expect(calls).toHaveLength(1);
      expect(chat().state.exchanges).toHaveLength(1);
    },
  );

  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["over 500 characters", "a".repeat(501)],
  ])("makes no request for a question that is %s", async (_, text) => {
    const { chat, send } = show();

    expect(await send(text)).toBe(false);

    expect(getToken).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(chat().state.exchanges).toHaveLength(0);
  });

  it("sends 500 characters between spaces", async () => {
    const { send } = show();

    await send(`  ${"a".repeat(500)}  `);

    expect(calls[0].body.question).toBe("a".repeat(500));
  });

  it("sends nothing after a limit", async () => {
    const { send, retry } = show();
    await send();
    await calls[0].refuse("VISITOR_LIMIT", 429);

    expect(await send()).toBe(false);
    await retry();

    expect(calls).toHaveLength(1);
  });

  it("writes nothing to the storage of the browser", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { send } = show();

    await send();
    await calls[0].send(startBlock, deltaBlock, doneBlock);
    await send();
    await calls[1].send(startBlock, doneBlock);

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});

describe("the token and the conversation", () => {
  it("sends a new token without a conversation, and none with one", async () => {
    const { send } = show();
    await send();
    expect(calls[0].body).toStrictEqual({
      question,
      turnstileToken: "token-1",
    });
    await calls[0].send(startBlock, doneBlock);

    await send("And after that?");

    expect(calls[1].body).toStrictEqual({
      question: "And after that?",
      conversationId,
    });
    expect(getToken).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["failed", (call: Call) => call.send(errorBlock)],
    ["was lost", (call: Call) => call.drop()],
    ["was stopped", undefined],
  ])("keeps the conversation when the answer %s", async (_, end) => {
    const { send, retry, stop } = show();
    await send();
    await calls[0].send(startBlock, deltaBlock);
    await (end ? end(calls[0]) : stop());

    await retry();
    await calls[1].drop();
    await send("Another one?");

    expect(calls[1].body).toStrictEqual({ question, conversationId });
    expect(calls[2].body.conversationId).toBe(conversationId);
    expect(getToken).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["was stopped", undefined],
    ["was lost", (call: Call) => call.drop()],
    ["was refused", (call: Call) => call.refuse("INTERNAL_ERROR", 500)],
  ])(
    "takes a new token to retry a first message that %s before start",
    async (_, end) => {
      const { send, retry, stop } = show();
      await send();
      await (end ? end(calls[0]) : stop());

      await retry();

      expect(calls[1].body).toStrictEqual({
        question,
        turnstileToken: "token-2",
      });
    },
  );

  it("makes no request without a token, and offers a retry", async () => {
    getToken.mockResolvedValueOnce(err("BOT_CHECK_UNAVAILABLE", "No widget."));
    const { latest, send, retry } = show();

    await send();

    expect(calls).toHaveLength(0);
    expect(latest()).toStrictEqual({
      question,
      status: "failed",
      message: chatTexts.botCheckFailed,
      retryable: true,
    });

    await retry();
    expect(calls[0].body.turnstileToken).toBe("token-1");
  });

  it("starts a new conversation on a retry after NOT_FOUND", async () => {
    const { latest, send, retry } = show();
    await send();
    await calls[0].send(startBlock, doneBlock);
    await send();
    await calls[1].refuse("NOT_FOUND", 404);
    await pass(60_000);

    // Nothing is sent again without the visitor.
    expect(latest()).toMatchObject({ status: "expired" });
    expect(calls).toHaveLength(2);
    expect(getToken).toHaveBeenCalledTimes(1);

    await retry();
    expect(calls[2].body).toStrictEqual({
      question,
      turnstileToken: "token-2",
    });
  });
});

describe("a slow start", () => {
  it("shows 3 seconds after the request is sent, not after send", async () => {
    const give = tokenLater();
    const { latest, send } = show();
    await send();

    await pass(10_000);
    expect(latest()).toMatchObject({ status: "searching" });

    await give();
    await pass(2999);
    expect(latest()).toMatchObject({ status: "searching" });

    await pass(1);
    expect(latest()).toMatchObject({ status: "slow-start" });
  });

  it("does not show once start has arrived", async () => {
    const { latest, send } = show();
    await send();
    await calls[0].send(startBlock);

    expect(vi.getTimerCount()).toBe(0);
    await pass(10_000);
    expect(latest()).toMatchObject({ status: "searching" });
  });
});

describe("stop", () => {
  it("cancels the wait for the token", async () => {
    const give = tokenLater();
    const { latest, send, stop } = show();
    await send();

    await stop();

    expect(getToken.mock.calls[0][0].aborted).toBe(true);
    expect(latest()).toStrictEqual({ question, status: "stopped", text: "" });

    await give();
    expect(calls).toHaveLength(0);
    expect(latest()).toMatchObject({ status: "stopped" });
  });

  it.each([
    ["the request", [], ""],
    ["start", [startBlock], ""],
    ["text", [startBlock, deltaBlock], "No"],
  ])("aborts after %s", async (_, blocks, text) => {
    const { latest, send, stop } = show();
    await send();
    if (blocks.length) await calls[0].send(...blocks);

    await stop();

    expect(calls[0].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(latest()).toStrictEqual({ question, status: "stopped", text });
  });

  it("ignores the late token of a request that was replaced", async () => {
    const give = tokenLater();
    const { latest, send, retry, stop } = show();
    await send();
    await stop();
    await retry();

    await give();

    expect(calls).toHaveLength(1);
    expect(calls[0].body.turnstileToken).toBe("token-1");
    expect(latest()).toMatchObject({ status: "searching" });
  });
});

describe("leaving the chat", () => {
  it("aborts the request and clears the timers on unmount", async () => {
    const { send, unmount } = show();
    await send();
    expect(vi.getTimerCount()).toBe(1);

    unmount();

    expect(calls[0].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts the wait for the token on unmount", async () => {
    const give = tokenLater();
    const { send, unmount } = show();
    await send();

    unmount();
    await give();

    expect(getToken.mock.calls[0][0].aborted).toBe(true);
    expect(calls).toHaveLength(0);
  });

  // Next.js keeps a page that was left, hidden in the DOM.
  it("stops the answer of a hidden page, which can be retried", async () => {
    let mode: "visible" | "hidden" = "visible";
    const { latest, send, retry, rerender } = show(({ children }) =>
      <Activity mode={mode}>{children}</Activity>,
    );
    await send();

    mode = "hidden";
    rerender();
    await pass();
    mode = "visible";
    rerender();
    await pass();

    expect(calls[0].signal.aborted).toBe(true);
    expect(latest()).toMatchObject({ status: "stopped" });
    await retry();
    expect(calls).toHaveLength(2);
  });

  it("works in strict mode", async () => {
    const { latest, send } = show(StrictMode);

    await send();
    await calls[0].send(startBlock, doneBlock);

    expect(calls).toHaveLength(1);
    expect(latest()).toMatchObject({ status: "answered" });
  });
});
