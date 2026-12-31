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
import { primaryButton, secondaryButton } from "./button-styles";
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

  const empty = state.exchanges.length === 0;

  return (
    <div className="flex flex-1 flex-col">
      <Announcer state={state} active={!source} />
      <FollowNewText text={state.exchanges} />
      <div
        className={`flex flex-1 flex-col gap-9 px-5 lg:px-18 ${empty ? "pt-5 lg:pt-10" : "py-8 lg:pt-14"}`}
      >
        {!empty && (
          <ul className="flex max-w-[760px] flex-col gap-10">
            {state.exchanges.map((exchange, index) => (
              // Exchanges are only added at the end.
              <li
                key={index}
                className="flex flex-col gap-4 text-lg leading-[1.6] wrap-anywhere"
              >
                <p className="text-[26px] leading-tight font-semibold tracking-[-0.01em] whitespace-pre-wrap">
                  {exchange.question}
                </p>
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
        {(empty || limited) && (
          <div className="flex flex-1 flex-col border-t-2 border-ink">
            {chatTexts.suggestedQuestions.map((question) => (
              <button
                key={question}
                type="button"
                disabled={limited}
                onClick={() => choose(question)}
                className="flex flex-1 items-center justify-between gap-4 border-b border-control py-4 text-left text-xl leading-tight font-semibold tracking-[-0.02em] last:border-transparent disabled:text-disabled-ink lg:text-[34px]"
              >
                {question}
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="square"
                  className="size-6 flex-none lg:size-[34px]"
                >
                  <path d="M5 12h13M13 6l6 6-6 6" />
                </svg>
              </button>
            ))}
          </div>
        )}
      </div>
      {/* At the bottom of the window, unless the window is too low for it. */}
      <div
        data-composer
        className="bottom-0 border-t border-line bg-background px-5 pt-6 pb-8 lg:px-18 [@media(min-height:30rem)]:sticky"
      >
        <div className="max-w-[760px]">
          <p id={limitId} className="font-medium not-empty:mb-3">
            {state.limitReason}
          </p>
          <form
            ref={form}
            aria-label={chatTexts.questionForm}
            tabIndex={limited ? -1 : undefined}
            onSubmit={onSubmit}
            className="flex flex-col gap-2.5"
          >
            <label htmlFor={inputId} className="text-[15px] leading-[1.3] font-semibold">
              {chatTexts.questionLabel}
            </label>
            <div className="flex flex-wrap items-end justify-end gap-2 rounded border-[1.5px] border-control p-2.5 has-[textarea:disabled]:bg-soft">
              <textarea
                ref={input}
                id={inputId}
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={onKeyDown}
                rows={2}
                disabled={limited}
                aria-invalid={tooLong}
                aria-describedby={describedBy || undefined}
                className="mr-2 min-w-0 flex-[1_1_12rem] resize-none rounded-sm bg-transparent px-1.5 py-1 text-base leading-normal"
              />
              {/* The buttons are siblings of the input: React then removes the
                  stop button, and runs its `keepFocus`, before a limit disables
                  the input. */}
              {running && (
                <button
                  ref={keepFocus}
                  type="button"
                  onClick={onStop}
                  className={secondaryButton}
                >
                  <span aria-hidden="true" className="size-[11px] bg-current" />
                  {chatTexts.stop}
                </button>
              )}
              <button
                type="submit"
                disabled={!canSend}
                className={primaryButton}
              >
                {chatTexts.send}
              </button>
            </div>
            {tooLong && (
              <div id={tooLongId}>
                <p>{chatTexts.questionTooLong}</p>
                <p>{chatTexts.characterCount(length, maxQuestionLength)}</p>
              </div>
            )}
          </form>
          {/* Cloudflare's widget, which shows only a challenge (ADR 0025). It
              is always in the page, and never inside a hidden element. */}
          <div ref={containerRef} data-testid="bot-check" />
        </div>
      </div>
      {source && (
        <SourcePanel source={source} onClose={() => setSource(undefined)}>
          <Announcer state={state} />
        </SourcePanel>
      )}
    </div>
  );
}
