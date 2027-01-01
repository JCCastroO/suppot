// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type {
  ConversationExchange,
  ConversationReply,
  SavedSource,
} from "../server/conversation-history";
import { ConversationView } from "./conversation-view";

afterEach(cleanup);

const source: SavedSource = {
  citationNumber: 1,
  documentName: "refund-policy.pdf",
  page: 2,
  excerpt: "Worn shoes cannot be returned.\nUnworn shoes can.",
  score: 0.8,
  documentDeleted: false,
};

const reply: ConversationReply = {
  outcome: "answered",
  content: "No, not worn ones [1].",
  sources: [source],
};

const exchange: ConversationExchange = {
  questionId: "00000000-0000-4000-8000-000000000001",
  question: "Can I return worn shoes?",
  createdAt: new Date("2027-01-02T10:00:00Z"),
  reply,
};

function show(...exchanges: Partial<ConversationExchange>[]) {
  return render(
    <ConversationView
      conversation={{
        id: "00000000-0000-4000-8000-000000000009",
        createdAt: new Date("2027-01-02T09:59:00Z"),
        exchanges: exchanges.map((changed, index) => ({
          ...exchange,
          questionId: `question-${index}`,
          ...changed,
        })),
      }}
    />,
  );
}

const messages = () =>
  within(
    screen.getByRole("list", { name: "Questions and replies" }),
  ).getAllByRole("listitem", {});
// The items of the outer list only: a reply has a list of its sources.
const exchangesShown = () =>
  messages().filter((item) => within(item).queryByRole("heading", { level: 2 }));
const sources = () =>
  within(screen.getByRole("list", { name: "Sources" })).getAllByRole(
    "listitem",
  );

describe("the messages of a conversation", () => {
  it("are in order, each reply under its question", () => {
    show(
      { question: "First?", reply: { ...reply, content: "One." } },
      { question: "Second?", reply: { ...reply, content: "Two." } },
    );

    const [first, second] = exchangesShown().map((item) => item.textContent);
    expect(first).toMatch(/First\?.*Outcome: Answered.*One\./);
    expect(first).not.toContain("Second?");
    expect(second).toMatch(/Second\?.*Outcome: Answered.*Two\./);
    expect(second).not.toContain("One.");
  });

  it.each([
    ["answered", "Outcome: Answered"],
    ["not_found", "Outcome: Not found"],
    ["error", "Outcome: Error"],
  ] as const)("show the outcome %s as text", (outcome, text) => {
    show({ reply: { ...reply, outcome, sources: [] } });

    expect(screen.getByText(text)).toBeDefined();
  });

  it("show No reply for a question without one", () => {
    show({ reply: null });

    expect(screen.getByText("No reply")).toBeDefined();
    expect(screen.queryByText(/Outcome/)).toBeNull();
  });

  it("show no answer text for an error reply", () => {
    show({
      reply: { outcome: "error", content: "Partial text", sources: [] },
    });

    expect(screen.getByText("Outcome: Error")).toBeDefined();
    expect(screen.queryByText("Partial text")).toBeNull();
    expect(screen.queryByText("No reply")).toBeNull();
  });

  it("show date and time in UTC, labelled", () => {
    const { container } = show({});
    const times = [...container.querySelectorAll("time")];

    expect(times.map((time) => time.getAttribute("datetime"))).toEqual([
      "2027-01-02T09:59:00.000Z",
      "2027-01-02T10:00:00.000Z",
    ]);
    for (const time of times) expect(time.textContent).toMatch(/ UTC$/);
  });
});

describe("a source of a reply", () => {
  it("shows number, document, page, whole excerpt and score", () => {
    const excerpt = `${"A long chunk. ".repeat(200)}The end.`;
    show({
      reply: { ...reply, sources: [{ ...source, excerpt, score: 0.41257 }] },
    });
    const [item] = sources();

    expect(within(item).getByText("[1] refund-policy.pdf")).toBeDefined();
    expect(within(item).getByText("Page 2")).toBeDefined();
    expect(item.querySelector("blockquote")!.textContent).toBe(excerpt);
    expect(within(item).getByText("Similarity score 0.413")).toBeDefined();
    expect(within(item).queryByText("Document deleted")).toBeNull();
  });

  it("shows a score with 3 decimals also when it has fewer", () => {
    show({});

    expect(screen.getByText("Similarity score 0.800")).toBeDefined();
  });

  it("keeps the excerpt of a deleted document, with a label", () => {
    show({
      reply: { ...reply, sources: [{ ...source, documentDeleted: true }] },
    });
    const [item] = sources();

    expect(within(item).getByText("Document deleted")).toBeDefined();
    expect(item.querySelector("blockquote")!.textContent).toBe(source.excerpt);
  });
});

describe("the stored text", () => {
  it("shows HTML and Markdown literally", () => {
    const markup = (name: string) =>
      `<img src=x onerror=alert(1)> **${name}** [a](/b) <a href="/">x</a>`;
    const { container } = show({
      question: markup("question"),
      reply: {
        outcome: "answered",
        content: markup("answer"),
        sources: [
          {
            ...source,
            documentName: markup("name"),
            excerpt: markup("excerpt"),
          },
        ],
      },
    });

    expect(screen.getByText(markup("question"))).toBeDefined();
    expect(screen.getByText(markup("answer"))).toBeDefined();
    expect(screen.getByText(`[1] ${markup("name")}`)).toBeDefined();
    expect(container.querySelector("blockquote")!.textContent).toBe(
      markup("excerpt"),
    );
    expect(container.querySelector("img, a, em")).toBeNull();
  });
});
