// The chat of one visit: it joins the stream client and the states (spec 10).
// Nothing is stored, so a reload starts a new conversation. It runs in the
// browser, so it imports no server code. The question is never logged.
import { useCallback, useEffect, useReducer, useRef } from "react";

import type { Result } from "@/shared/lib/result";

import { maxQuestionLength } from "../question-limits";
import { askQuestion } from "./ask-question";
import { chatReducer, initialChatState, type ChatAction } from "./chat-state";

/** A new token of the bot check for each call (ADR 0025). */
export type GetToken = (
  signal: AbortSignal,
) => Promise<Result<string, "BOT_CHECK_UNAVAILABLE">>;

const slowStartMs = 3000;

export function useChat(getToken: GetToken) {
  const [state, render] = useReducer(chatReducer, initialChatState);
  // The same state, ahead of the next render: two calls in one tick, and a
  // request that goes on, must see what the calls before them did.
  const latest = useRef(initialChatState);
  const lastRequestId = useRef(0);
  // Of the latest request, for the wait for its token and for its answer.
  const controller = useRef<AbortController>(undefined);

  const dispatch = useCallback((action: ChatAction) => {
    latest.current = chatReducer(latest.current, action);
    render(action);
  }, []);

  const stop = useCallback(() => {
    controller.current?.abort();
    dispatch({ type: "stop" });
  }, [dispatch]);

  // The cleanup also runs when Next.js hides a page that was left. The page
  // keeps its state, so the answer is stopped and can be retried.
  useEffect(() => stop, [stop]);

  async function request(requestId: number, signal: AbortSignal) {
    const { exchanges, conversationId } = latest.current;
    const { question } = exchanges.at(-1)!;

    // Only the first message of a conversation takes a token (ADR 0024).
    let turnstileToken: string | undefined;
    if (conversationId === undefined) {
      const token = await getToken(signal);
      // Stopped while waiting: the state says so already.
      if (signal.aborted) return;
      if (!token.ok) {
        const update = { type: "bot-check-unavailable" } as const;
        dispatch({ type: "received", requestId, update });
        return;
      }
      turnstileToken = token.value;
    }

    const timer = setTimeout(
      () => dispatch({ type: "slow-start", requestId }),
      slowStartMs,
    );
    signal.addEventListener("abort", () => clearTimeout(timer));

    const message = { question, conversationId, turnstileToken };
    for await (const update of askQuestion(message, signal)) {
      // Every update is a start or an end, or comes after one.
      clearTimeout(timer);
      // Ignored by the reducer once this request is over.
      dispatch({ type: "received", requestId, update });
    }
  }

  /** Whether the state took the action, and so a request was begun. */
  function begin(
    action: { type: "ask"; question: string } | { type: "retry" },
  ): boolean {
    const requestId = lastRequestId.current + 1;
    const before = latest.current;
    dispatch({ ...action, requestId });
    // The reducer refuses while a request runs, after a limit and, for a retry,
    // when none is offered.
    if (latest.current === before) return false;

    lastRequestId.current = requestId;
    controller.current = new AbortController();
    void request(requestId, controller.current.signal);
    return true;
  }

  /** False if nothing was sent, so the input can keep its text. */
  function send(text: string): boolean {
    const question = text.trim();
    if (question === "" || question.length > maxQuestionLength) return false;

    return begin({ type: "ask", question });
  }

  const retry = () => {
    begin({ type: "retry" });
  };

  return { state, send, retry, stop };
}
