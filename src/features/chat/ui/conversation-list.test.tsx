// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ConversationSummary } from "../server/conversation-history";
import { ConversationList } from "./conversation-list";

afterEach(cleanup);

const conversation: ConversationSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  firstQuestion: "How long does delivery take?",
  createdAt: new Date("2027-01-02T23:05:00Z"),
  questionCount: 2,
  hasNotFound: false,
};

const label = "Has an unanswered question";
const emptyText =
  "No conversations yet. They appear here after customers ask questions.";

function show(
  items: ConversationSummary[],
  { nextCursor = null as string | null, hasCursor = false } = {},
) {
  return render(
    <ConversationList page={{ items, nextCursor }} hasCursor={hasCursor} />,
  );
}

const rows = () => screen.getAllByRole("listitem");
const link = (name: string) => screen.queryByRole("link", { name });

describe("a row of the conversation list", () => {
  it("shows the first question as a link to the detail", () => {
    show([conversation]);

    const first = link(conversation.firstQuestion)!;
    expect(first.getAttribute("href")).toBe(
      `/admin/conversations/${conversation.id}`,
    );
    // Shortened with CSS: the whole text stays in the page.
    expect(first.classList).toContain("truncate");
  });

  it("shows the date and time in UTC, labelled", () => {
    const { container } = show([conversation]);
    const time = container.querySelector("time")!;

    expect(time.getAttribute("datetime")).toBe("2027-01-02T23:05:00.000Z");
    expect(time.textContent).toMatch(/^Jan 2, 2027, 11:05\sPM UTC$/);
  });

  it.each([
    [1, "1 question"],
    [3, "3 questions"],
  ])("shows the number of questions: %i", (questionCount, text) => {
    show([{ ...conversation, questionCount }]);

    expect(within(rows()[0]).getByText(text)).toBeDefined();
  });

  it("says in text when a question had no answer", () => {
    show([
      { ...conversation, hasNotFound: true },
      { ...conversation, id: "00000000-0000-4000-8000-000000000002" },
    ]);

    expect(within(rows()[0]).getByText(label)).toBeDefined();
    expect(within(rows()[1]).queryByText(label)).toBeNull();
  });

  it("shows HTML and Markdown literally", () => {
    const markup = '<img src=x onerror=alert(1)> **bold** [a](/b) <a href="/">';
    const { container } = show([{ ...conversation, firstQuestion: markup }]);

    expect(link(markup)).not.toBeNull();
    expect(container.querySelector("img, strong, em")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});

describe("the paging of the conversation list", () => {
  it("carries the cursor in the Next link", () => {
    show([conversation], { nextCursor: "1798930000000_abc&d" });

    expect(link("Next")!.getAttribute("href")).toBe(
      "/admin/conversations?cursor=1798930000000_abc%26d",
    );
    expect(link("Newest")).toBeNull();
  });

  it("links to the newest page when there is a cursor", () => {
    show([conversation], { hasCursor: true });

    expect(link("Newest")!.getAttribute("href")).toBe("/admin/conversations");
    expect(link("Next")).toBeNull();
  });

  it("has no paging links on a single page", () => {
    show([conversation]);

    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("an empty conversation list", () => {
  it("explains what will appear", () => {
    show([]);

    expect(screen.getByText(emptyText)).toBeDefined();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("does not say so when reached with a cursor", () => {
    show([], { hasCursor: true });

    expect(screen.queryByText(emptyText)).toBeNull();
    expect(screen.getByText("There are no older conversations.")).toBeDefined();
    expect(link("Newest")).not.toBeNull();
  });
});
