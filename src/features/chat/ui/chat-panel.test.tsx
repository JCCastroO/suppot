// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatPanel } from "./chat-panel";
import type { Turnstile, WidgetOptions } from "./turnstile-script";

const siteKey = "1x00000000000000000000AA";
const token = "token-of-the-widget";
const conversationId = "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11";
const suggestions = [
  "Can I return shoes I've already worn?",
  "How long does delivery take?",
  "What does the warranty cover?",
  "How do I reset my password?",
];
const block = (name: string, data: object) =>
  `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

let widgets: { container: HTMLElement; options: WidgetOptions }[];
let stream: ReadableStreamDefaultController<Uint8Array>;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  widgets = [];
  vi.stubGlobal("turnstile", {
    render: vi.fn<Turnstile["render"]>((container, options) => {
      widgets.push({ container, options });
      return `widget-${widgets.length}`;
    }),
    remove: vi.fn<Turnstile["remove"]>(),
  });
  // Each response stays open until the test ends it.
  fetchMock.mockReset().mockImplementation(async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => void (stream = controller),
    });
    return new Response(body);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve)));
/** What the widget does once the visitor is verified. */
const passBotCheck = async () => {
  widgets.at(-1)!.options.callback(token);
  await settle();
};
const sendBlocks = async (...blocks: string[]) => {
  for (const text of blocks) stream.enqueue(new TextEncoder().encode(text));
  await settle();
};
const finishAnswer = () =>
  sendBlocks(
    block("start", { conversationId, messageId: conversationId }),
    block("done", { outcome: "answered", content: "Yes.", sources: [] }),
  );

const input = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your question" });
const sendButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const type = (value: string) =>
  fireEvent.change(input(), { target: { value } });
/** Whether the key was left to the browser, which adds a line for Enter. */
const press = async (init: object = {}) => {
  const left = fireEvent.keyDown(input(), { key: "Enter", ...init });
  await settle();
  return left;
};
const sentBodies = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string));
const sentQuestions = () =>
  screen.queryAllByRole("listitem").map((item) => item.textContent);

async function mount() {
  const view = render(<ChatPanel siteKey={siteKey} />);
  await settle();
  return view;
}

describe("the empty state", () => {
  it("shows the input and the 4 suggested questions", async () => {
    await mount();

    expect(input().value).toBe("");
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual([...suggestions, "Send"]);
    expect(sentQuestions()).toEqual([]);
  });

  it("runs no bot check before a question is sent", async () => {
    await mount();
    type("Hello?");

    expect(widgets).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(suggestions)("sends a chosen question: %s", async (question) => {
    await mount();

    fireEvent.click(screen.getByRole("button", { name: question }));
    await settle();

    expect(sentQuestions()).toEqual([question]);
    expect(widgets.at(-1)!.options.sitekey).toBe(siteKey);
    await passBotCheck();

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      "/api/messages",
      expect.anything(),
    );
    expect(sentBodies()).toEqual([{ question, turnstileToken: token }]);
  });

  it("drops the suggestions after the first message", async () => {
    await mount();

    type("Hello?");
    await press();

    for (const name of suggestions) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(document.activeElement).toBe(input());
  });

  it("keeps what was typed when a suggestion is chosen", async () => {
    await mount();
    type("My own question");

    fireEvent.click(screen.getByRole("button", { name: suggestions[1] }));
    await settle();

    expect(input().value).toBe("My own question");
    expect(document.activeElement).toBe(input());
  });
});

describe("the keys of the input", () => {
  it("sends with Enter and empties the input", async () => {
    await mount();
    type("Hello?");

    expect(await press()).toBe(false);
    await passBotCheck();

    expect(input().value).toBe("");
    expect(sentBodies()).toMatchObject([{ question: "Hello?" }]);
  });

  it("leaves Shift+Enter to the browser, which adds a line", async () => {
    await mount();
    type("Hello?");

    expect(await press({ shiftKey: true })).toBe(true);
    expect(sentQuestions()).toEqual([]);
  });

  it.each([
    ["during IME composition", { isComposing: true }],
    // Safari ends the composition before the key.
    ["that ends IME composition in Safari", { keyCode: 229 }],
  ])("does not send with an Enter %s", async (_, init) => {
    await mount();
    type("こんにちは");

    expect(await press(init)).toBe(true);
    expect(sentQuestions()).toEqual([]);
    expect(input().value).toBe("こんにちは");
  });

  it("sends nothing and adds no line for an empty question", async () => {
    await mount();
    type("  ");

    expect(await press()).toBe(false);
    expect(sentQuestions()).toEqual([]);
    expect(widgets).toEqual([]);
  });
});

describe("the send button", () => {
  it.each(["", "  \n ", "a".repeat(501)])(
    "is disabled for %j",
    async (value) => {
      await mount();
      type(value);

      expect(sendButton().disabled).toBe(true);
    },
  );

  it("sends the question", async () => {
    await mount();
    type("  Hello?  ");

    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await settle();

    expect(sentQuestions()).toEqual(["Hello?"]);
    expect(input().value).toBe("");
    expect(document.activeElement).toBe(input());
  });

  it("is disabled while a request runs, and the input is not", async () => {
    await mount();
    type("First?");
    await press();

    // While the bot check runs, and then while the answer comes.
    for (const step of [async () => {}, passBotCheck]) {
      await step();
      type("Second?");

      expect(input().disabled).toBe(false);
      expect(input().readOnly).toBe(false);
      expect(input().value).toBe("Second?");
      expect(sendButton().disabled).toBe(true);
      expect(await press()).toBe(false);
      expect(input().value).toBe("Second?");
      expect(sentQuestions()).toEqual(["First?"]);
    }

    await finishAnswer();
    expect(sendButton().disabled).toBe(false);

    await press();
    expect(sentQuestions()).toEqual(["First?", "Second?"]);
    // A follow-up takes no token (ADR 0024).
    expect(sentBodies()[1]).toEqual({ question: "Second?", conversationId });
    expect(widgets).toHaveLength(1);
  });
});

describe("a question that is too long", () => {
  const message =
    "Your question is too long to send. Use 500 characters or fewer.";

  it("has no counter and no message up to 500 characters", async () => {
    await mount();
    type(`  ${"a".repeat(500)}  `);

    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByText(/\/ 500/)).toBeNull();
    expect(input().getAttribute("aria-invalid")).toBe("false");
    expect(sendButton().disabled).toBe(false);
  });

  it("says why it cannot be sent, and cuts nothing", async () => {
    await mount();
    const text = "a".repeat(512);
    type(text);

    expect(screen.getByText(message)).toBeDefined();
    expect(screen.getByText("512 / 500")).toBeDefined();
    expect(input().getAttribute("aria-invalid")).toBe("true");
    const described = input().getAttribute("aria-describedby")!;
    expect(document.getElementById(described)!.textContent).toContain(message);
    expect(input().hasAttribute("maxlength")).toBe(false);

    expect(await press()).toBe(false);
    expect(input().value).toBe(text);
    expect(sentQuestions()).toEqual([]);
  });
});

describe("the container of the widget", () => {
  const hidden = (element: Element | null): boolean =>
    element !== null &&
    (element.matches("[hidden], [aria-hidden=true], [inert], dialog, details") ||
      (element as HTMLElement).style.display === "none" ||
      (element as HTMLElement).style.visibility === "hidden" ||
      /(^| )(hidden|invisible|sr-only)( |$)/.test(element.className) ||
      hidden(element.parentElement));

  it("is in the page and not inside a hidden element", async () => {
    await mount();
    type("Hello?");
    await press();
    const [{ container }] = widgets;

    expect(container.isConnected).toBe(true);
    expect(hidden(container)).toBe(false);

    act(() => widgets[0].options["before-interactive-callback"]());
    expect(container.isConnected).toBe(true);
    expect(hidden(container)).toBe(false);
  });
});
