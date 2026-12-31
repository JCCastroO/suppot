// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatSource } from "../chat-events";
import { AnswerText } from "./answer-text";
import { SourcePanel } from "./source-panel";

// jsdom has no modal dialogs. A browser sends `close` in a later task. The stub
// moves no focus, so every move of the focus below is made by our own code.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.open = true;
  },
  close(this: HTMLDialogElement) {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event("close")));
  },
});

const source: ChatSource = {
  citationNumber: 1,
  documentName: "refund-policy.pdf",
  page: 2,
  excerpt: "Worn shoes cannot be returned.",
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pass = () => act(() => vi.advanceTimersByTimeAsync(0));

function Answer({ shown }: { shown: ChatSource }) {
  const [selected, setSelected] = useState<ChatSource>();
  return (
    <>
      <AnswerText
        answer={{ text: "No [1]. Never [1].", sources: [shown] }}
        onSelectSource={setSelected}
      />
      {selected && (
        <SourcePanel
          source={selected}
          onClose={() => setSelected(undefined)}
        />
      )}
    </>
  );
}

const show = (shown = source) =>
  render(
    <StrictMode>
      <Answer shown={shown} />
    </StrictMode>,
  );

const citation = (index: number) =>
  screen.getAllByRole("button", { name: /^Source 1:/ })[index];
const dialog = () => screen.getByRole<HTMLDialogElement>("dialog");
const noDialog = () => expect(screen.queryByRole("dialog")).toBeNull();
const closeButton = () => screen.getByRole("button", { name: "Close" });
const excerpt = () => screen.getByRole("region", { name: "Excerpt" });

// Not focused by the test: a click does not focus a button in every browser.
async function open(index = 0) {
  fireEvent.click(citation(index));
  await pass();
}

describe("the source panel", () => {
  it("shows the document name, the page and the whole excerpt", async () => {
    const long = `Start.\n${"Long text. ".repeat(500)}\nEnd.`;
    show({ ...source, excerpt: long });

    await open();

    expect(screen.getByRole("heading").textContent).toBe("refund-policy.pdf");
    expect(dialog().textContent).toContain("Page 2");
    expect(excerpt().textContent).toBe(long);
  });

  it("shows markup in the name and the excerpt as characters", async () => {
    const markup = '<img src=x onerror=alert(1)><a href="/">a</a>';
    show({
      ...source,
      documentName: `<b>manual</b>.pdf`,
      excerpt: `<script>alert(1)</script>${markup}`,
    });

    await open();

    expect(dialog().querySelector("script, img, a, b")).toBeNull();
    expect(screen.getByRole("heading").textContent).toBe("<b>manual</b>.pdf");
    expect(excerpt().textContent).toBe(`<script>alert(1)</script>${markup}`);
  });

  it("is a modal dialog named by the document, with the focus inside", async () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    show();

    await open();

    expect(
      screen.getByRole("dialog", {
        name: "refund-policy.pdf",
        description: "Page 2",
      }),
    ).toBe(dialog());
    expect(showModal).toHaveBeenCalled();
    expect(document.activeElement).toBe(closeButton());
    showModal.mockRestore();
  });

  // jsdom does no layout: the classes stand for the scrolling.
  it("keeps a long excerpt in a box that scrolls and takes the focus", async () => {
    show();

    await open();

    expect(dialog().classList).toContain("open:flex");
    // A height of its own, as a sheet and at the right edge.
    expect(dialog().classList).toContain("h-[max(71dvh,min(30rem,100dvh))]");
    expect(dialog().classList).toContain("lg:h-dvh");
    expect(excerpt().classList).toContain("overflow-y-auto");
    expect(excerpt().classList).toContain("min-h-0");
    expect(excerpt().tabIndex).toBe(0);
  });
});

describe("closing the source panel", () => {
  // Escape is the browser's own: it closes the dialog, which jsdom cannot do.
  const ways = {
    "the close button": () => fireEvent.click(closeButton()),
    "the browser, as on Escape": () => dialog().close(),
  };

  it.each(Object.entries(ways))("works with %s", async (_, close) => {
    show();

    for (const index of [1, 0]) {
      await open(index);
      const element = dialog();
      close();
      await pass();

      noDialog();
      expect(element.open).toBe(false);
      expect(document.activeElement).toBe(citation(index));
    }
  });
});
