"use client";

// The chat of the public page (spec 10): the questions with their answers, the
// form and the source of a citation.

import {
  type KeyboardEvent,
  type SubmitEvent,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { ChatSource } from "../chat-events";
import { maxQuestionLength } from "../question-limits";
import { Announcer } from "./announcer";
import { canRetry, isRunning } from "./chat-state";
import { chatTexts } from "./chat-texts";
import { ExchangeAnswer } from "./exchange-answer";
import { FollowNewText } from "./follow-new-text";
import { SourcePanel } from "./source-panel";
import { useChat } from "./use-chat";
import { useTurnstile } from "./use-turnstile";

/** The site key of the bot check, read by the server at run time (ADR 0025). */
export function ChatPanel({ siteKey }: { siteKey: string }) {
  const { containerRef, getToken } = useTurnstile(siteKey);
  const { state, send, retry, stop } = useChat(getToken);
  // Of the citation that was chosen. Unset while the panel is closed.
  const [source, setSource] = useState<ChatSource>();
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const inputId = useId();
  const tooLongId = useId();
  const limitId = useId();

  // Of the trimmed text, as that is what is sent.
  const length = text.trim().length;
  const tooLong = length > maxQuestionLength;
  const running = isRunning(state);
  const limited = state.limitReason !== undefined;
  const canSend = length > 0 && !tooLong && !running && !limited;
  // Only the latest exchange can be retried.
  const retryable = canRetry(state) ? state.exchanges.length - 1 : undefined;
  const describedBy = [limited && limitId, tooLong && tooLongId]
    .filter(Boolean)
    .join(" ");

  // The control that was used is disabled or gone after it, so the focus would
  // be lost.
  const focusInput = () => input.current?.focus();

  // The stop button goes when the answer ends, which the visitor does not
  // choose. The cleanup of its ref still sees it with the focus. Nothing
  // scrolls: the visitor may be reading further up.
  const keepFocus = useCallback(
    (button: HTMLButtonElement | null) => () => {
      if (document.activeElement === button) {
        input.current?.focus({ preventScroll: true });
      }
    },
    [],
  );

  // A limit disables the input, which cannot keep the focus. The form takes it:
  // its name is short, so the reason is still told only once.
  useLayoutEffect(() => {
    if (limited && document.activeElement === input.current) {
      form.current?.focus({ preventScroll: true });
    }
  }, [limited]);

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

  function onRetry() {
    retry();
    focusInput();
  }

  function onStop() {
    stop();
    focusInput();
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
      <Announcer state={state} active={!source} />
      <FollowNewText text={state.exchanges} />
      {state.exchanges.length > 0 && (
        <ul className="flex flex-col gap-4">
          {state.exchanges.map((exchange, index) => (
            // Exchanges are only added at the end.
            <li key={index} className="flex flex-col gap-2 break-words">
              <p className="whitespace-pre-wrap">{exchange.question}</p>
              <ExchangeAnswer
                exchange={exchange}
                onSelectSource={setSource}
                onRetry={index === retryable ? onRetry : undefined}
              />
            </li>
          ))}
        </ul>
      )}
      {/* After a limit they are back, disabled, as the input is. */}
      {(state.exchanges.length === 0 || limited) && (
        <div className="flex flex-col items-start gap-2">
          {chatTexts.suggestedQuestions.map((question) => (
            <button
              key={question}
              type="button"
              disabled={limited}
              onClick={() => choose(question)}
              className="rounded border border-zinc-500 px-3 py-2 disabled:opacity-50"
            >
              {question}
            </button>
          ))}
        </div>
      )}
      <p id={limitId}>{state.limitReason}</p>
      <form
        ref={form}
        aria-label={chatTexts.questionForm}
        tabIndex={limited ? -1 : undefined}
        onSubmit={onSubmit}
        className="flex flex-col items-start gap-2"
      >
        <label htmlFor={inputId}>{chatTexts.questionLabel}</label>
        <textarea
          ref={input}
          id={inputId}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          rows={3}
          disabled={limited}
          aria-invalid={tooLong}
          aria-describedby={describedBy || undefined}
          className="self-stretch rounded border border-zinc-500 px-3 py-2 disabled:opacity-50"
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
        {running && (
          <button
            ref={keepFocus}
            type="button"
            onClick={onStop}
            className="rounded border border-zinc-500 px-3 py-2"
          >
            {chatTexts.stop}
          </button>
        )}
      </form>
      {/* Cloudflare's widget, which shows only a challenge (ADR 0025). It is
          always in the page, and never inside a hidden element. */}
      <div ref={containerRef} data-testid="bot-check" />
      {source && (
        <SourcePanel source={source} onClose={() => setSource(undefined)}>
          <Announcer state={state} />
        </SourcePanel>
      )}
    </div>
  );
}
