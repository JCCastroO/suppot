import { describe, expect, it } from "vitest";

import type { ChatSource } from "../chat-events";
import type { AnswerUpdate } from "./ask-question";
import {
  canRetry,
  chatReducer,
  initialChatState,
  type ChatAction,
  type ChatState,
} from "./chat-state";
import { chatTexts } from "./chat-texts";

const conversationId = "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11";
const question = "Can I return used shoes?";
const sources: ChatSource[] = [
  {
    citationNumber: 1,
    documentName: "refund-policy.pdf",
    page: 2,
    excerpt: "Worn shoes cannot be returned.",
  },
];

type Update = Extract<ChatAction, { type: "received" }>["update"];

const ask = (requestId = 1, asked = question): ChatAction => ({
  type: "ask",
  requestId,
  question: asked,
});
const retry = (requestId = 2): ChatAction => ({ type: "retry", requestId });
const slowStart = (requestId = 1): ChatAction => ({
  type: "slow-start",
  requestId,
});
const stop: ChatAction = { type: "stop" };
const received = (update: Update, requestId = 1): ChatAction => ({
  type: "received",
  requestId,
  update,
});

const start: AnswerUpdate = {
  type: "start",
  conversationId,
  messageId: "9d2c6c3a-1b7e-4f0a-8d0e-5a4b3c2d1e0f",
};
const delta = (text: string): AnswerUpdate => ({ type: "delta", text });
const done: AnswerUpdate = {
  type: "done",
  outcome: "answered",
  content: "No, worn shoes cannot be returned [1].",
  sources,
};
const notFound: AnswerUpdate = {
  type: "done",
  outcome: "not_found",
  content: "I couldn't find this in the help documents.",
  sources: [],
};
const streamError = (retryable: boolean): AnswerUpdate => ({
  type: "error",
  code: retryable ? "ANSWER_FAILED" : "SERVICE_UNAVAILABLE",
  message: "The server's message.",
  retryable,
});
const refused = (code: string): AnswerUpdate => ({
  type: "refused",
  code,
  message: `The message of ${code}.`,
});
const lost: AnswerUpdate = { type: "connection-lost" };
const aborted: AnswerUpdate = { type: "aborted" };

const run = (actions: ChatAction[], from: ChatState = initialChatState) =>
  actions.reduce(chatReducer, from);
/** The latest exchange after one question and these updates. */
const after = (...updates: Update[]) =>
  run([ask(), ...updates.map((update) => received(update))]).exchanges.at(-1);
/** A conversation with one answered question. */
const answered = run([ask(), received(start), received(done)]);

describe("the states of spec 10", () => {
  it("is empty at first", () => {
    expect(initialChatState).toStrictEqual({ exchanges: [] });
    expect(canRetry(initialChatState)).toBe(false);
  });

  it("is searching once a question is asked", () => {
    expect(run([ask()]).exchanges).toStrictEqual([
      { question, requestId: 1, status: "searching", started: false },
    ]);
  });

  it("is a slow start when no start has arrived in time", () => {
    expect(run([ask(), slowStart()]).exchanges).toStrictEqual([
      { question, requestId: 1, status: "slow-start" },
    ]);
  });

  it("is streaming from the first text", () => {
    expect(after(start, delta("No"))).toStrictEqual({
      question,
      requestId: 1,
      status: "streaming",
      text: "No",
    });
  });

  it("is answered after done", () => {
    expect(after(start, done)).toStrictEqual({
      question,
      status: "answered",
      text: "No, worn shoes cannot be returned [1].",
      sources,
    });
  });

  it("is not found after done says so", () => {
    expect(after(start, notFound)).toStrictEqual({
      question,
      status: "not_found",
      text: "I couldn't find this in the help documents.",
      sources: [],
    });
  });

  it("is limit reached when a limit refuses", () => {
    const state = run([ask(), received(refused("VISITOR_LIMIT"))]);

    expect(state.exchanges).toStrictEqual([
      { question, status: "limit-reached" },
    ]);
    expect(state.limitReason).toBe("The message of VISITOR_LIMIT.");
  });

  it("is connection lost when the stream breaks", () => {
    expect(after(start, lost)).toStrictEqual({
      question,
      status: "connection-lost",
      text: "",
    });
  });
});

describe("the text of an answer", () => {
  it("grows with each delta", () => {
    expect(after(start, delta("No, "), delta("worn"))).toMatchObject({
      text: "No, worn",
    });
  });

  it.each([
    ["answered", done],
    ["not_found", notFound],
  ])("is replaced by the content of done when %s", (status, last) => {
    const { content, sources } = last as Extract<
      AnswerUpdate,
      { type: "done" }
    >;

    expect(after(start, delta("Some "), delta("text"), last)).toStrictEqual({
      question,
      status,
      text: content,
      sources,
    });
  });
});

describe("a slow start", () => {
  it("ends when start arrives, and searches until the first text", () => {
    const state = run([ask(), slowStart(), received(start)]);

    expect(state.exchanges).toStrictEqual([
      { question, requestId: 1, status: "searching", started: true },
    ]);
    expect(run([received(delta("No"))], state).exchanges[0]).toMatchObject({
      status: "streaming",
    });
  });

  it.each([
    ["start", [start]],
    ["text", [start, delta("No")]],
    ["the end", [start, done]],
  ])("cannot begin after %s", (_, updates) => {
    const state = run([ask(), ...updates.map((update) => received(update))]);

    expect(chatReducer(state, slowStart())).toBe(state);
  });

  it("can be stopped", () => {
    expect(run([ask(), slowStart(), stop]).exchanges[0]).toStrictEqual({
      question,
      status: "stopped",
      text: "",
    });
  });
});

describe("a failure", () => {
  it.each<[string, Update, string]>([
    ["an error event", streamError(true), "The server's message."],
    ["an unknown response", { type: "failed" }, chatTexts.generalFailure],
    ["no token", { type: "bot-check-unavailable" }, chatTexts.botCheckFailed],
    [
      "a refused bot check",
      refused("BOT_CHECK_FAILED"),
      "The message of BOT_CHECK_FAILED.",
    ],
    [
      "another refusal",
      refused("INTERNAL_ERROR"),
      "The message of INTERNAL_ERROR.",
    ],
  ])("offers a retry after %s", (_, update, message) => {
    const state = run([ask(), received(update)]);

    expect(state.exchanges).toStrictEqual([
      { question, status: "failed", message, retryable: true },
    ]);
    expect(state.limitReason).toBeUndefined();
    expect(canRetry(state)).toBe(true);
  });

  it("has the text of spec 09 when there is no token", () => {
    expect(chatTexts.botCheckFailed).toBe(
      "We couldn't verify your request. Reload the page and try again.",
    );
  });

  it("offers no retry for an error that cannot be retried", () => {
    const state = run([ask(), received(start), received(streamError(false))]);

    expect(state.exchanges).toStrictEqual([
      {
        question,
        status: "failed",
        message: "The server's message.",
        retryable: false,
      },
    ]);
    expect(canRetry(state)).toBe(false);
    expect(chatReducer(state, retry())).toBe(state);
  });

  it("offers no retry when the refusal is SERVICE_UNAVAILABLE", () => {
    const state = run([ask(), received(refused("SERVICE_UNAVAILABLE"))]);

    expect(state.exchanges[0]).toMatchObject({
      status: "failed",
      message: "The message of SERVICE_UNAVAILABLE.",
      retryable: false,
    });
    expect(canRetry(state)).toBe(false);
    expect(state.limitReason).toBeUndefined();
  });

  it("that cannot be retried does not block new questions", () => {
    const state = run([
      ask(),
      received(streamError(false)),
      ask(2, "And boots?"),
    ]);

    expect(state.limitReason).toBeUndefined();
    expect(state.exchanges.map((exchange) => exchange.status)).toEqual([
      "failed",
      "searching",
    ]);
  });

  it.each<[string, Update]>([
    ["failed", streamError(true)],
    ["stopped", aborted],
    ["connection-lost", lost],
  ])("keeps the question when %s", (status, update) => {
    expect(after(start, delta("No"), update)).toMatchObject({
      question,
      status,
    });
  });
});

describe("an incomplete answer", () => {
  it.each<[string, ChatAction]>([
    ["connection-lost", received(lost)],
    ["stopped", received(aborted)],
    ["stopped", stop],
  ])("keeps its partial text as %s", (status, last) => {
    const state = run([
      ask(),
      received(start),
      received(delta("No, ")),
      received(delta("worn")),
      last,
    ]);

    expect(state.exchanges).toStrictEqual([
      { question, status, text: "No, worn" },
    ]);
    expect(canRetry(state)).toBe(true);
  });

  it.each([
    ["before start", []],
    ["after start", [received(start)]],
  ])("can be stopped %s", (_, actions) => {
    expect(run([ask(), ...actions, stop]).exchanges).toStrictEqual([
      { question, status: "stopped", text: "" },
    ]);
  });

  it("is not made by a stop when nothing runs", () => {
    expect(chatReducer(initialChatState, stop)).toBe(initialChatState);
    expect(chatReducer(answered, stop)).toBe(answered);
  });
});

describe("a limit", () => {
  it.each(["VISITOR_LIMIT", "DEMO_PAUSED"])(
    "of %s blocks sending and keeps the message of the server",
    (code) => {
      const state = run([ask(2), received(refused(code), 2)], answered);

      expect(state.limitReason).toBe(`The message of ${code}.`);
      expect(state.exchanges).toHaveLength(2);
      expect(state.exchanges[1]).toStrictEqual({
        question,
        status: "limit-reached",
      });
      expect(canRetry(state)).toBe(false);
      expect(chatReducer(state, ask(3))).toBe(state);
      expect(chatReducer(state, retry(3))).toBe(state);
    },
  );
});

describe("a retry", () => {
  const failed = run([ask(2), received(streamError(true), 2)], answered);

  it("replaces the failed exchange, with the question once", () => {
    expect(chatReducer(failed, retry(3)).exchanges).toStrictEqual([
      answered.exchanges[0],
      { question, requestId: 3, status: "searching", started: false },
    ]);
  });

  it("is only for the latest exchange", () => {
    const state = run([ask(3, "And boots?"), received(done, 3)], failed);

    expect(canRetry(state)).toBe(false);
    expect(chatReducer(state, retry(4))).toBe(state);
  });

  it("does nothing while a request runs, or with nothing asked", () => {
    const running = run([ask()]);

    expect(chatReducer(running, retry())).toBe(running);
    expect(chatReducer(initialChatState, retry())).toBe(initialChatState);
  });
});

describe("the conversation", () => {
  it.each<[string, Update]>([
    ["answered", done],
    ["failed", streamError(true)],
    ["stopped", aborted],
    ["lost", lost],
  ])("is kept by later questions when %s", (_, last) => {
    const state = run([ask(), received(start), received(last), ask(2)]);

    expect(state.conversationId).toBe(conversationId);
  });

  describe("that is not found", () => {
    const expired = run([ask(2), received(refused("NOT_FOUND"), 2)], answered);

    it("is expired, without its id, and keeps earlier exchanges", () => {
      expect(expired).toStrictEqual({
        exchanges: [answered.exchanges[0], { question, status: "expired" }],
        conversationId: undefined,
      });
      expect(canRetry(expired)).toBe(true);
    });

    it("is replaced by a new one on a retry", () => {
      const state = chatReducer(expired, retry(3));

      expect(state.conversationId).toBeUndefined();
      expect(state.exchanges).toHaveLength(2);
      expect(state.exchanges[1]).toMatchObject({ status: "searching" });
    });
  });
});

describe("a second question while a request runs", () => {
  it("is ignored", () => {
    const state = run([ask()]);

    expect(chatReducer(state, ask(2, "And boots?"))).toBe(state);
  });
});

describe("a request that is no longer the current one", () => {
  const late: [string, ChatAction][] = [
    ["start", received(start)],
    ["delta", received(delta("late"))],
    ["done", received(done)],
    ["error", received(streamError(true))],
    ["limit", received(refused("VISITOR_LIMIT"))],
    ["not found", received(refused("NOT_FOUND"))],
    ["failed", received({ type: "failed" })],
    ["lost connection", received(lost)],
    ["abort", received(aborted)],
    ["slow start", slowStart()],
  ];

  it.each(late)("changes nothing with its %s after a stop", (_, action) => {
    const state = run([ask(), stop]);

    expect(chatReducer(state, action)).toBe(state);
  });

  it.each(late)("changes nothing with its %s after a retry", (_, action) => {
    const state = run([ask(), stop, retry(2)]);

    expect(chatReducer(state, action)).toBe(state);
  });
});
