// The answer to one question, by the state of its exchange (spec 10, "States").
// The reason of a limit is not here: it belongs to the whole chat.

import type { ChatSource } from "../chat-events";
import { AnswerText } from "./answer-text";
import { secondaryButton } from "./button-styles";
import type { Exchange } from "./chat-state";
import { chatTexts } from "./chat-texts";
import { Icon } from "./icon";

type Props = {
  exchange: Exchange;
  onSelectSource: (source: ChatSource) => void;
  /** Set only for an exchange that offers a retry. */
  onRetry?: () => void;
};

/** What went wrong, in the error style. */
function ErrorNote({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2.5 text-base leading-normal font-medium text-error">
      <Icon name="warning" className="size-5" />
      <span>{text}</span>
    </p>
  );
}

export function ExchangeAnswer({ exchange, onSelectSource, onRetry }: Props) {
  const retryButton = onRetry && (
    <button
      type="button"
      onClick={onRetry}
      className={`self-start ${secondaryButton}`}
    >
      <Icon name="retry" className="size-[18px]" />
      {chatTexts.retry}
    </button>
  );

  switch (exchange.status) {
    case "searching":
    case "slow-start":
      return (
        <p>
          {/* Still and full with reduced motion. */}
          <span className="-ml-1.5 box-decoration-clone bg-linear-to-r from-highlight to-highlight bg-size-[100%_100%] bg-no-repeat px-1.5 py-[3px] motion-safe:animate-sweep">
            {exchange.status === "searching"
              ? chatTexts.searching
              : chatTexts.slowStart}
          </span>
        </p>
      );
    case "streaming":
      return (
        <AnswerText
          answer={exchange}
          onSelectSource={onSelectSource}
          streaming
        />
      );
    case "answered":
      return <AnswerText answer={exchange} onSelectSource={onSelectSource} />;
    case "stopped":
    case "connection-lost":
      return (
        <>
          {exchange.text !== "" && (
            <AnswerText answer={exchange} onSelectSource={onSelectSource} />
          )}
          {/* A stop was the visitor's choice, and is no error. */}
          {exchange.status === "stopped" ? (
            <p className="text-base text-muted">{chatTexts.stopped}</p>
          ) : (
            <ErrorNote text={chatTexts.connectionLost} />
          )}
          {retryButton}
        </>
      );
    // Calm, and not an alert (spec 10, requirement 4).
    case "not_found":
      return (
        <>
          <AnswerText answer={exchange} onSelectSource={onSelectSource} />
          <div className="flex items-start gap-3.5 rounded bg-soft px-5 py-[18px] text-[15px] leading-normal lg:text-base lg:leading-normal">
            <Icon name="mail" className="size-5 max-lg:hidden" />
            <p>
              {chatTexts.supportPrompt}{" "}
              <a
                href={`mailto:${chatTexts.supportEmail}`}
                className="font-semibold underline underline-offset-3"
              >
                {chatTexts.supportEmail}
              </a>
            </p>
          </div>
        </>
      );
    case "failed":
      return (
        <>
          <ErrorNote text={exchange.message} />
          {retryButton}
        </>
      );
    case "expired":
      return (
        <>
          <p className="text-muted">{chatTexts.conversationExpired}</p>
          {retryButton}
        </>
      );
    case "limit-reached":
      return null;
  }
}
