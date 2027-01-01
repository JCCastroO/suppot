// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { UnansweredQuestion } from "../server/conversation-history";
import { UnansweredList } from "./unanswered-list";

afterEach(cleanup);

const unanswered: UnansweredQuestion = {
  questionId: "00000000-0000-4000-8000-000000000001",
  question: "Do you ship to the moon?",
  createdAt: new Date("2027-01-02T23:05:00Z"),
  conversationId: "00000000-0000-4000-8000-0000000000aa",
};

const emptyText =
  "No unanswered questions. Questions that the documents could not answer will appear here.";

function show(
  items: UnansweredQuestion[],
  { nextCursor = null as string | null, hasCursor = false } = {},
) {
  return render(
    <UnansweredList page={{ items, nextCursor }} hasCursor={hasCursor} />,
  );
}

const rows = () => screen.queryAllByRole("listitem");
const link = (name: string) => screen.queryByRole("link", { name });

describe("a row of the unanswered questions", () => {
  it("shows the question as a link to its conversation", () => {
    show([unanswered]);

    expect(link(unanswered.question)!.getAttribute("href")).toBe(
      `/admin/conversations/${unanswered.conversationId}`,
    );
  });

  it("shows the date and time in UTC, labelled, and no other text", () => {
    const { container } = show([unanswered]);
    const time = container.querySelector("time")!;

    expect(time.getAttribute("datetime")).toBe("2027-01-02T23:05:00.000Z");
    expect(time.textContent).toMatch(/^Jan 2, 2027, 11:05\sPM UTC$/);
    expect(rows()[0].textContent).toBe(
      `${unanswered.question}${time.textContent}`,
    );
  });

  it("is one for each question, also of the same conversation", () => {
    show([
      unanswered,
      {
        ...unanswered,
        questionId: "00000000-0000-4000-8000-000000000002",
        question: "And to Mars?",
      },
    ]);

    expect(rows().map((row) => row.querySelector("a")!.textContent)).toEqual([
      unanswered.question,
      "And to Mars?",
    ]);
  });

  it("shows HTML and Markdown literally", () => {
    const markup = '<img src=x onerror=alert(1)> **bold** [a](/b) <a href="/">';
    const { container } = show([{ ...unanswered, question: markup }]);

    expect(link(markup)).not.toBeNull();
    expect(container.querySelector("img, strong, em")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});

describe("the paging of the unanswered questions", () => {
  it("carries the cursor in the Next link", () => {
    show([unanswered], { nextCursor: "1798930000000_abc&d" });

    expect(link("Next")!.getAttribute("href")).toBe(
      "/admin/unanswered-questions?cursor=1798930000000_abc%26d",
    );
    expect(link("Newest")).toBeNull();
  });

  it("links to the newest page when there is a cursor", () => {
    show([unanswered], { hasCursor: true });

    expect(link("Newest")!.getAttribute("href")).toBe(
      "/admin/unanswered-questions",
    );
    expect(link("Next")).toBeNull();
  });

  it("has no paging links on a single page", () => {
    show([unanswered]);

    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("an empty list of unanswered questions", () => {
  it("explains what will appear", () => {
    show([]);

    expect(screen.getByText(emptyText)).toBeDefined();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("does not say so when reached with a cursor", () => {
    show([], { hasCursor: true });

    expect(screen.queryByText(emptyText)).toBeNull();
    expect(
      screen.getByText("There are no older unanswered questions."),
    ).toBeDefined();
    expect(link("Newest")).not.toBeNull();
  });
});
