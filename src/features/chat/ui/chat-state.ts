// The states of the chat and their transitions (spec 10), for `useReducer`. The
// reducer is pure: the caller sends the requests, numbers them and owns the
// timers. It runs in the browser, so it imports no server code.

import type { ChatSource } from "../chat-events";
import type { AnswerUpdate } from "./ask-question";
import { chatTexts } from "./chat-texts";

/** An exchange whose request is still running. */
type Running = { requestId: number } & (
  | { status: "searching"; started: boolean }
  /** No `start` in time. The caller decides when. */
  | { status: "slow-start" }
  | { status: "streaming"; text: string }
);

type Ended =
  | { status: "answered" | "not_found"; text: string; sources: ChatSource[] }
  | { status: "failed"; message: string; retryable: boolean }
  /** The text is incomplete, and may be empty. */
  | { status: "stopped" | "connection-lost"; text: string }
  /** The conversation is gone. A retry starts a new one. */
  | { status: "expired" }
  /** The reason is in `limitReason`. */
  | { status: "limit-reached" };

export type Exchange = { question: string } & (Running | Ended);

export type ChatState = {
  /** In the order asked. None is the empty state. */
  exchanges: Exchange[];
  /** Unset for a new conversation. */
  conversationId?: string;
  /** Set by a limit of the server. Then nothing more can be sent. */
  limitReason?: string;
};

export type ChatAction =
  /** Ignored while a request runs, and after a limit. */
  | { type: "ask"; requestId: number; question: string }
  /** Asks the latest question again, under a new request. */
  | { type: "retry"; requestId: number }
  | { type: "slow-start"; requestId: number }
  | { type: "stop" }
  /** What became of a request. Ignored once that request is over. */
  | {
      type: "received";
      requestId: number;
      update: AnswerUpdate | { type: "bot-check-unavailable" };
    };

export const initialChatState: ChatState = { exchanges: [] };

const runningOf = (state: ChatState) => {
  const latest = state.exchanges.at(-1);
  return latest && "requestId" in latest ? latest : undefined;
};

/** Whether a request runs. Then no other can be sent. */
export const isRunning = (state: ChatState) => runningOf(state) !== undefined;

/** The text so far. */
const textOf = (running: Running) =>
  running.status === "streaming" ? running.text : "";

/** Whether the latest exchange, the only one that can be, offers a retry. */
export function canRetry(state: ChatState): boolean {
  if (state.limitReason !== undefined) return false;

  const latest = state.exchanges.at(-1);
  switch (latest?.status) {
    case "failed":
      return latest.retryable;
    case "stopped":
    case "connection-lost":
    case "expired":
      return true;
    default:
      return false;
  }
}

const replaceLatest = (state: ChatState, exchange: Exchange): ChatState => ({
  ...state,
  exchanges: [...state.exchanges.slice(0, -1), exchange],
});

const searching = (question: string, requestId: number): Exchange => ({
  question,
  requestId,
  status: "searching",
  started: false,
});

function receive(
  state: ChatState,
  running: Running & { question: string },
  update: Extract<ChatAction, { type: "received" }>["update"],
): ChatState {
  const { question, requestId } = running;
  const become = (ended: Ended) =>
    replaceLatest(state, { question, ...ended });
  const fail = (message: string, retryable = true) =>
    become({ status: "failed", message, retryable });

  switch (update.type) {
    case "start":
      return {
        ...replaceLatest(state, {
          question,
          requestId,
          status: "searching",
          started: true,
        }),
        conversationId: update.conversationId,
      };
    case "delta":
      return replaceLatest(state, {
        question,
        requestId,
        status: "streaming",
        text: textOf(running) + update.text,
      });
    case "done":
      return become({
        status: update.outcome,
        text: update.content,
        sources: update.sources,
      });
    case "error":
      return fail(update.message, update.retryable);
    case "refused":
      if (update.code === "VISITOR_LIMIT" || update.code === "DEMO_PAUSED") {
        return {
          ...become({ status: "limit-reached" }),
          limitReason: update.message,
        };
      }
      if (update.code === "NOT_FOUND") {
        return {
          ...become({ status: "expired" }),
          conversationId: undefined,
        };
      }
      // As its `error` event, it cannot be retried.
      return fail(update.message, update.code !== "SERVICE_UNAVAILABLE");
    case "failed":
      return fail(chatTexts.generalFailure);
    case "bot-check-unavailable":
      return fail(chatTexts.botCheckFailed);
    case "connection-lost":
      return become({ status: "connection-lost", text: textOf(running) });
    case "aborted":
      return become({ status: "stopped", text: textOf(running) });
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  const running = runningOf(state);

  switch (action.type) {
    case "ask":
      if (running || state.limitReason !== undefined) return state;
      return {
        ...state,
        exchanges: [
          ...state.exchanges,
          searching(action.question, action.requestId),
        ],
      };
    case "retry":
      if (!canRetry(state)) return state;
      return replaceLatest(
        state,
        searching(state.exchanges.at(-1)!.question, action.requestId),
      );
    case "slow-start":
      if (
        running?.requestId !== action.requestId ||
        running.status !== "searching" ||
        running.started
      ) {
        return state;
      }
      return replaceLatest(state, {
        question: running.question,
        requestId: action.requestId,
        status: "slow-start",
      });
    case "stop":
      if (!running) return state;
      return receive(state, running, { type: "aborted" });
    case "received":
      if (running?.requestId !== action.requestId) return state;
      return receive(state, running, action.update);
  }
}
