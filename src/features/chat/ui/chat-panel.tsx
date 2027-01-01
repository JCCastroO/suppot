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
import { Icon } from "./icon";
import { SourcePanel } from "./source-panel";
import { useChat } from "./use-chat";
import { useTurnstile } from "./use-turnstile";

/**
 * Tells globals.css how tall the composer is, which differs by state and width,
 * so that what takes the focus is scrolled clear of it.
 */
function measureComposer(composer: HTMLDivElement) {
  // jsdom has none, and lays nothing out either.
  if (typeof ResizeObserver === "undefined") return;

  const { style } = document.documentElement;
  const observer = new ResizeObserver(() =>
    style.setProperty("--composer-height", `${composer.offsetHeight}px`),
  );
  observer.observe(composer, { box: "border-box" });
  return () => {
    observer.disconnect();
    style.removeProperty("--composer-height");
  };
}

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
        className={`flex flex-1 flex-col gap-5 px-4 lg:gap-9 lg:px-18 ${empty ? "pt-4 lg:pt-10" : "py-5 lg:pt-14 lg:pb-8"}`}
      >
        {/* Before the suggestions: one of them also sends a question. */}
        {empty && (
          <p className="max-w-[760px] text-sm leading-normal lg:text-base lg:leading-normal">
            {chatTexts.storageNotice}
          </p>
        )}
        {!empty && (
          <ul className="flex max-w-[760px] flex-col gap-10">
            {state.exchanges.map((exchange, index) => (
              // Exchanges are only added at the end.
              <li
                key={index}
                className="flex flex-col gap-4 text-base leading-[1.6] wrap-anywhere lg:text-lg lg:leading-[1.6]"
              >
                <p className="text-xl leading-tight font-semibold tracking-[-0.01em] whitespace-pre-wrap max-lg:-mb-1 lg:text-[26px] lg:leading-tight">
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
        {/* After a limit they are back, disabled, as the input is, and small:
            the conversation stays the main thing. */}
        {(empty || limited) && (
          <div
            className={`flex flex-col ${limited ? "max-w-[760px] border-t border-line" : "flex-1 border-t-2 border-ink"}`}
          >
            {chatTexts.suggestedQuestions.map((question) => (
              <button
                key={question}
                type="button"
                disabled={limited}
                onClick={() => choose(question)}
                className={`flex items-center justify-between gap-4 border-b text-left ${limited ? "min-h-11 border-line py-2.5 text-base leading-tight font-medium text-disabled-ink lg:min-h-12 lg:text-[17px] lg:leading-tight" : "flex-[1_1_0px] border-control py-4 text-xl leading-[1.2] font-semibold last:border-transparent lg:text-[34px] lg:leading-tight lg:tracking-[-0.02em]"}`}
              >
                {question}
                <Icon
                  name="arrow"
                  className={
                    limited ? "size-[18px]" : "size-[22px] lg:size-[34px]"
                  }
                />
              </button>
            ))}
          </div>
        )}
      </div>
      {/* At the bottom of the window, unless the window is too low for it. The
          narrow one is smaller, and stays also in a lower window, such as one
          with the on-screen keyboard open (globals.css). */}
      <div
        ref={measureComposer}
        data-composer
        className="bottom-0 border-t border-line bg-background px-4 pt-3.5 pb-4 max-lg:[@media(min-height:20rem)]:sticky lg:px-18 lg:pt-6 lg:pb-8 [@media(min-height:30rem)]:sticky"
      >
        <div className="max-w-[760px]">
          {limited && (
            <div className="mb-2 flex items-start gap-3 rounded bg-highlight px-4 py-3.5 leading-normal font-medium lg:mb-2.5">
              <Icon name="clock" className="size-5" />
              <p id={limitId}>{state.limitReason}</p>
            </div>
          )}
          {/* Cloudflare's widget, which shows only a challenge (ADR 0025). It
              is always in the page, and never inside a hidden element. */}
          <div ref={containerRef} data-testid="bot-check" />
          <form
            ref={form}
            aria-label={chatTexts.questionForm}
            tabIndex={limited ? -1 : undefined}
            onSubmit={onSubmit}
            className="flex flex-col gap-2 lg:gap-2.5"
          >
            <label htmlFor={inputId} className="text-[15px] leading-[1.3] font-semibold">
              {chatTexts.questionLabel}
            </label>
            <div className="flex flex-wrap items-end justify-end gap-x-2 gap-y-1.5 rounded border-[1.5px] border-control p-2.5 has-[textarea:disabled]:border-line has-[textarea:disabled]:bg-soft has-[textarea[aria-invalid=true]]:border-2 has-[textarea[aria-invalid=true]]:border-error">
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
                // Narrow, it is a row of its own, of one line, which grows with
                // the text where the browser can do that. Wide and too long, it
                // shows 8 lines, where the window has the room.
                className="min-w-0 flex-[1_1_12rem] resize-none rounded-sm bg-transparent px-1.5 py-1 text-base leading-normal max-lg:field-sizing-content max-lg:max-h-[min(6.5rem,20dvh)] max-lg:min-h-8 max-lg:basis-full max-lg:not-supports-[field-sizing:content]:h-8 lg:mr-2 lg:[@media(min-height:48rem)]:aria-invalid:h-50"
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
              <div
                id={tooLongId}
                className="flex justify-between gap-4 text-[15px] leading-normal font-medium text-error"
              >
                <p>{chatTexts.questionTooLong}</p>
                <p className="whitespace-nowrap tabular-nums">
                  {chatTexts.characterCount(length, maxQuestionLength)}
                </p>
              </div>
            )}
          </form>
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
