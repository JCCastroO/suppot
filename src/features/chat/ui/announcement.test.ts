import { describe, expect, it } from "vitest";

import { announcementOf } from "./announcement";
import type { ChatState, Exchange } from "./chat-state";

const question = "Hello?";
const source = {
  citationNumber: 1,
  documentName: "refund-policy.pdf",
  page: 2,
  excerpt: "Worn shoes cannot be returned.",
};
const of = (exchange: Exchange, rest: Partial<ChatState> = {}) =>
  announcementOf({ exchanges: [exchange], ...rest });
const textOf = (exchange: Exchange, rest?: Partial<ChatState>) =>
  of(exchange, rest)?.text;

describe("announcementOf", () => {
  it("is nothing before a question", () => {
    expect(announcementOf({ exchanges: [] })).toBeUndefined();
  });

  it("is nothing new while the text arrives", () => {
    expect(
      of({ question, requestId: 1, status: "streaming", text: "Worn" }),
    ).toBeUndefined();
  });

  it("is nothing new once a searching answer has started", () => {
    // Told already, or the slow start was told after it.
    expect(
      of({ question, requestId: 1, status: "searching", started: true }),
    ).toBeUndefined();
  });

  it.each<[Exchange, string]>([
    [
      { question, requestId: 1, status: "searching", started: false },
      "Searching the documents...",
    ],
    [
      { question, requestId: 1, status: "slow-start" },
      "Waking up the demo. This can take a few seconds.",
    ],
    [{ question, status: "stopped", text: "Worn" }, "Stopped"],
    [
      { question, status: "connection-lost", text: "Worn" },
      "Connection lost. This answer is incomplete.",
    ],
    [
      { question, status: "expired" },
      "This conversation has expired. Try again to start a new one.",
    ],
    [
      { question, status: "failed", message: "No luck.", retryable: true },
      "No luck.",
    ],
  ])("is the text of the state: %o", (exchange, text) => {
    expect(textOf(exchange)).toBe(text);
  });

  it("is the reason of a limit", () => {
    const exchange: Exchange = { question, status: "limit-reached" };

    expect(textOf(exchange, { limitReason: "No more today." })).toBe(
      "No more today.",
    );
  });

  it("says which source a citation is, not its brackets", () => {
    expect(
      textOf({
        question,
        status: "answered",
        text: "No returns [1]. Not even boots [7].",
        sources: [source],
      }),
      // A number without a source is ordinary text, as on the screen.
    ).toBe("No returns (source 1). Not even boots [7].");
  });

  it("adds the support contact to a not_found answer", () => {
    expect(
      textOf({
        question,
        status: "not_found",
        text: "I couldn't find this.",
        sources: [],
      }),
    ).toBe(
      "I couldn't find this. You can ask our support team: support@northwind-outfitters.example",
    );
  });

  it("tells an exchange from an equal one before it", () => {
    const answered: Exchange = {
      question,
      status: "answered",
      text: "Yes.",
      sources: [],
    };
    const first = announcementOf({ exchanges: [answered] })!;
    const second = announcementOf({ exchanges: [answered, answered] })!;

    expect(second.text).toBe(first.text);
    expect(second.id).not.toBe(first.id);
  });
});
