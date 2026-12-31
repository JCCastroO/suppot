"use client";

// The question form of the public page (spec 10, requirement 1). The answer is
// not shown yet.

import {
  type KeyboardEvent,
  type SubmitEvent,
  useId,
  useRef,
  useState,
} from "react";

import { maxQuestionLength } from "../question-limits";
import { isRunning } from "./chat-state";
import { chatTexts } from "./chat-texts";
import { useChat } from "./use-chat";
import { useTurnstile } from "./use-turnstile";

/** The site key of the bot check, read by the server at run time (ADR 0025). */
export function ChatPanel({ siteKey }: { siteKey: string }) {
  const { containerRef, getToken } = useTurnstile(siteKey);
  const { state, send } = useChat(getToken);
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const inputId = useId();
  const tooLongId = useId();

  // Of the trimmed text, as that is what is sent.
  const length = text.trim().length;
  const tooLong = length > maxQuestionLength;
  const canSend = length > 0 && !tooLong && !isRunning(state);

  // The control that was used is disabled or gone after it, so the focus would
  // be lost.
  const focusInput = () => input.current?.focus();

  function submit() {
    // Refused while a request runs: the text stays for later.
    if (send(text)) {
      setText("");
      focusInput();
    }
  }

  function choose(question: string) {
    if (send(question)) focusInput();
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey) return;
    // Enter that ends an IME composition. Safari reports it only by its code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    event.preventDefault();
    submit();
  }

  return (
    <div className="flex flex-col gap-4">
      {state.exchanges.length === 0 ? (
        <div className="flex flex-col items-start gap-2">
          {chatTexts.suggestedQuestions.map((question) => (
            <button
              key={question}
              type="button"
              onClick={() => choose(question)}
              className="rounded border border-zinc-500 px-3 py-2"
            >
              {question}
            </button>
          ))}
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {state.exchanges.map(({ question }, index) => (
            // Exchanges are only added at the end.
            <li key={index} className="break-words whitespace-pre-wrap">
              {question}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={onSubmit} className="flex flex-col items-start gap-2">
        <label htmlFor={inputId}>{chatTexts.questionLabel}</label>
        <textarea
          ref={input}
          id={inputId}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          aria-invalid={tooLong}
          aria-describedby={tooLong ? tooLongId : undefined}
          className="self-stretch rounded border border-zinc-500 px-3 py-2"
        />
        {tooLong && (
          <div id={tooLongId}>
            <p>{chatTexts.questionTooLong}</p>
            <p>{chatTexts.characterCount(length, maxQuestionLength)}</p>
          </div>
        )}
        <button
          type="submit"
          disabled={!canSend}
          className="rounded border border-zinc-500 px-3 py-2 disabled:opacity-50"
        >
          {chatTexts.send}
        </button>
      </form>
      {/* Cloudflare's widget, which shows only a challenge (ADR 0025). It is
          always in the page, and never inside a hidden element. */}
      <div ref={containerRef} data-testid="bot-check" />
    </div>
  );
}
