// The answer to one question, by the state of its exchange (spec 10, "States").
// The reason of a limit is not here: it belongs to the whole chat.

import type { ChatSource } from "../chat-events";
import { AnswerText } from "./answer-text";
import { secondaryButton } from "./button-styles";
import type { Exchange } from "./chat-state";
import { chatTexts } from "./chat-texts";

type Props = {
  exchange: Exchange;
  onSelectSource: (source: ChatSource) => void;
  /** Set only for an exchange that offers a retry. */
  onRetry?: () => void;
};

export function ExchangeAnswer({ exchange, onSelectSource, onRetry }: Props) {
  const retryButton = onRetry && (
    <button
      type="button"
      onClick={onRetry}
      className={`self-start ${secondaryButton}`}
    >
      {chatTexts.retry}
    </button>
  );

  switch (exchange.status) {
    case "searching":
      return (
        <p>
          {/* Still and full with reduced motion. */}
          <span className="-ml-1.5 bg-linear-to-r from-highlight to-highlight bg-size-[100%_100%] bg-no-repeat px-1.5 py-[3px] motion-safe:animate-sweep">
            {chatTexts.searching}
          </span>
        </p>
      );
    case "slow-start":
      return <p>{chatTexts.slowStart}</p>;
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
          <p className="italic">
            {exchange.status === "stopped"
              ? chatTexts.stopped
              : chatTexts.connectionLost}
          </p>
          {retryButton}
        </>
      );
    // Calm, and not an alert (spec 10, requirement 4).
    case "not_found":
      return (
        <>
          <AnswerText answer={exchange} onSelectSource={onSelectSource} />
          <p>
            {chatTexts.supportPrompt}{" "}
            <a href={`mailto:${chatTexts.supportEmail}`} className="underline">
              {chatTexts.supportEmail}
            </a>
          </p>
        </>
      );
    case "failed":
    case "expired":
      return (
        <>
          <p>
            {exchange.status === "failed"
              ? exchange.message
              : chatTexts.conversationExpired}
          </p>
          {retryButton}
        </>
      );
    case "limit-reached":
      return null;
  }
}
