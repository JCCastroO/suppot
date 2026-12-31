// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatSource } from "../chat-events";
import { AnswerText } from "./answer-text";
import { chatReducer, initialChatState, type ChatAction } from "./chat-state";

const refunds: ChatSource = {
  citationNumber: 1,
  documentName: "refund-policy.pdf",
  page: 2,
  excerpt: "Worn shoes cannot be returned.",
};
const shipping: ChatSource = {
  citationNumber: 2,
  documentName: "shipping-policy.pdf",
  page: 5,
  excerpt: "Delivery takes five days.",
};
const refundsName = "Source 1: refund-policy.pdf, page 2";
const shippingName = "Source 2: shipping-policy.pdf, page 5";

const onSelectSource = vi.fn<(source: ChatSource) => void>();

afterEach(() => {
  cleanup();
  onSelectSource.mockReset();
});

const show = (text: string, sources?: ChatSource[]) =>
  render(
    <AnswerText
      answer={{ text, sources }}
      onSelectSource={onSelectSource}
    />,
  ).container;

const buttons = () => screen.queryAllByRole("button");

describe("the text of an answer", () => {
  it("shows markup and Markdown as characters", () => {
    const text = [
      "<script>alert(1)</script>",
      "<img src=x onerror=alert(1)>",
      "![a](https://example.com/a.png)",
      "[link](javascript:alert(1))",
    ].join("\n");

    const container = show(text, [refunds]);

    expect(container.querySelector("script, img, a")).toBeNull();
    expect(container.textContent).toBe(text);
  });

  it("keeps the line breaks, in the document and on the screen", () => {
    const text = "First line.\nSecond line [1].\n\n  - Indented.";

    const container = show(text, [refunds]);

    expect(container.textContent).toBe(text);
    // jsdom applies no stylesheet, so the class stands for the rendering.
    expect(container.firstElementChild?.classList).toContain(
      "whitespace-pre-wrap",
    );
  });
});

describe("a citation in a finished answer", () => {
  it("is a button named by its number, document and page", () => {
    const container = show("No [1]. It takes five days [2].", [
      refunds,
      shipping,
    ]);

    expect(screen.getByRole("button", { name: refundsName }).textContent).toBe(
      "[1]",
    );
    expect(screen.getByRole("button", { name: shippingName }).textContent).toBe(
      "[2]",
    );
    expect(buttons()).toHaveLength(2);
    expect(container.textContent).toBe("No [1]. It takes five days [2].");
  });

  it("is one button for each of two markers in a row", () => {
    show("No [1][2].", [refunds, shipping]);

    expect(buttons()).toHaveLength(2);
    screen.getByRole("button", { name: refundsName });
    screen.getByRole("button", { name: shippingName });
  });

  it("is a button again when its number is repeated", () => {
    show("No [1]. Never [1].", [refunds]);

    const repeated = screen.getAllByRole("button", { name: refundsName });
    expect(repeated).toHaveLength(2);
    for (const button of repeated) fireEvent.click(button);
    expect(onSelectSource.mock.calls).toEqual([[refunds], [refunds]]);
  });

  it("stays plain text without a source", () => {
    const text = "No [3], as in [2024].";

    const container = show(text, [refunds]);

    expect(buttons()).toHaveLength(0);
    expect(container.textContent).toBe(text);
  });

  it("reports its own source when pressed, and no other", () => {
    show("No [1]. It takes five days [2].", [refunds, shipping]);

    fireEvent.click(screen.getByRole("button", { name: shippingName }));

    expect(onSelectSource.mock.calls).toEqual([[shipping]]);
  });

  it("does not submit a form around the answer", () => {
    show("No [1].", [refunds]);

    expect(buttons()[0].getAttribute("type")).toBe("button");
  });
});

describe("an answer that is not finished", () => {
  const text = "No [1], and [2]";
  const ended: Record<string, ChatAction | undefined> = {
    streaming: undefined,
    stopped: { type: "stop" },
    "connection-lost": {
      type: "received",
      requestId: 1,
      update: { type: "connection-lost" },
    },
  };

  it.each(Object.keys(ended))("has no button while %s", (status) => {
    const actions: (ChatAction | undefined)[] = [
      { type: "ask", requestId: 1, question: "Can I return used shoes?" },
      { type: "received", requestId: 1, update: { type: "delta", text } },
      ended[status],
    ];
    const exchange = actions
      .filter((action) => action !== undefined)
      .reduce(chatReducer, initialChatState).exchanges[0];
    expect(exchange.status).toBe(status);
    if (!("text" in exchange)) throw new Error("An exchange without text");

    const { container } = render(
      <AnswerText answer={exchange} onSelectSource={onSelectSource} />,
    );

    expect(buttons()).toHaveLength(0);
    expect(container.textContent).toBe(text);
  });
});
