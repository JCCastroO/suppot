// The answer to one question, by the state of its exchange (spec 10, "States").
// The text of a failure and of a limit is not shown yet.

import type { ChatSource } from "../chat-events";
import { AnswerText } from "./answer-text";
import type { Exchange } from "./chat-state";
import { chatTexts } from "./chat-texts";

type Props = {
  exchange: Exchange;
  onSelectSource: (source: ChatSource) => void;
};

export function ExchangeAnswer({ exchange, onSelectSource }: Props) {
  switch (exchange.status) {
    case "searching":
      return <p>{chatTexts.searching}</p>;
    case "slow-start":
      return <p>{chatTexts.slowStart}</p>;
    case "streaming":
    case "answered":
    case "stopped":
    case "connection-lost":
      return (
        <AnswerText answer={exchange} onSelectSource={onSelectSource} />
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
    case "limit-reached":
      return null;
  }
}
