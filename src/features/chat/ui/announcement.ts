// What a screen reader is told about the chat (spec 10, "Accessibility").

import { writtenCitation } from "../citation-marker";
import type { ChatState, Exchange } from "./chat-state";
import { chatTexts } from "./chat-texts";

export type Announcement = {
  /** Differs from the one before it, also when the text is the same. */
  id: string;
  text: string;
};

const citations = new RegExp(writtenCitation, "g");

/** A screen reader reads brackets badly, or not at all. */
const spoken = ({
  text,
  sources,
}: Extract<Exchange, { status: "answered" | "not_found" }>) =>
  text.replace(citations, (marker, number) =>
    sources.some(({ citationNumber }) => citationNumber === Number(number))
      ? chatTexts.spokenCitation(Number(number))
      : marker,
  );

function textOf(
  exchange: Exchange,
  limitReason: string | undefined,
): string | undefined {
  switch (exchange.status) {
    // Once started, there is nothing new to tell: the search was told, or the
    // slow start after it.
    case "searching":
      return exchange.started ? undefined : chatTexts.searching;
    case "slow-start":
      return chatTexts.slowStart;
    // Not word by word: only the finished answer is told.
    case "streaming":
      return undefined;
    case "answered":
      return spoken(exchange);
    case "not_found":
      return `${spoken(exchange)} ${chatTexts.supportPrompt} ${chatTexts.supportEmail}`;
    case "stopped":
      return chatTexts.stopped;
    case "connection-lost":
      return chatTexts.connectionLost;
    case "expired":
      return chatTexts.conversationExpired;
    case "failed":
      return exchange.message;
    case "limit-reached":
      return limitReason;
  }
}

/** Unset when there is nothing new to tell. */
export function announcementOf({
  exchanges,
  limitReason,
}: ChatState): Announcement | undefined {
  const latest = exchanges.at(-1);
  const text = latest && textOf(latest, limitReason);
  if (text === undefined) return undefined;

  return { id: `${exchanges.length}:${latest!.status}`, text };
}
