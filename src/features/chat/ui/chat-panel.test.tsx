// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatSource } from "../chat-events";
import { ChatPanel } from "./chat-panel";
import type { Turnstile, WidgetOptions } from "./turnstile-script";

// jsdom has no modal dialogs.
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.open = true;
  },
  close(this: HTMLDialogElement) {
    this.open = false;
  },
});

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Lets `ms` pass with fake timers, and one task without them. */
const settle = (ms = 0) =>
  act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
    else await new Promise<void>((resolve) => setTimeout(resolve));
  });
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
// An exchange is a list item: its question, and then its answer.
const sentQuestions = () =>
  screen
    .queryAllByRole("listitem")
    .map((item) => item.firstElementChild!.textContent);

/** The text on the screen, not the one of the live region. */
const shown = (text: string) =>
  screen.getByText(text, { ignore: "[role=status] *" });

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

  it("says before the suggestions that questions are sent and stored", async () => {
    await mount();

    // The sentence that the owner approved (ADR 0028), not the constant of the
    // code.
    const notice = screen.getByText(
      "Your questions are sent to OpenAI to generate answers, stored for 90 days and can be read by our team. Please don't share personal information.",
    );
    expect(
      notice.compareDocumentPosition(
        screen.getByRole("button", { name: suggestions[0] }),
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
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
    (element.matches(
      "[hidden], [aria-hidden=true], [inert], dialog, details",
    ) ||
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

const startBlock = block("start", {
  conversationId,
  messageId: conversationId,
});
const delta = (text: string) => block("delta", { text });
const done = (
  content: string,
  sources: ChatSource[] = [],
  outcome: "answered" | "not_found" = "answered",
) => block("done", { outcome, content, sources });

const searching = "Searching the documents...";
const slowStart = "Waking up the demo. This can take a few seconds.";
const stopButton = () => screen.queryByRole("button", { name: "Stop" });
/** The answer of the exchange, without its question. */
const answer = (index = 0) => {
  const [, ...rest] = screen.getAllByRole("listitem")[index].children;
  return rest.map((element) => element.textContent).join("");
};

/** Sends a question, and passes the bot check of a first one. */
async function ask(question = "Hello?") {
  const checked = widgets.length > 0;
  type(question);
  await press();
  if (!checked) await passBotCheck();
}

describe("an answer as it arrives", () => {
  it("shows searching, then a slow start, then the text", async () => {
    vi.useFakeTimers();
    await mount();

    await ask();
    expect(answer()).toBe(searching);

    await settle(2999);
    expect(answer()).toBe(searching);

    await settle(1);
    expect(answer()).toBe(slowStart);

    await sendBlocks(startBlock, delta("Worn shoes "));
    expect(answer()).toBe("Worn shoes ");

    await sendBlocks(delta("stay [1]."));
    expect(answer()).toBe("Worn shoes stay [1].");
    // A citation is a button only once the answer is finished.
    expect(screen.queryByRole("button", { name: /^Source/ })).toBeNull();
  });

  it("goes on searching once start has arrived", async () => {
    vi.useFakeTimers();
    await mount();
    await ask();

    await sendBlocks(startBlock);
    await settle(10_000);

    expect(answer()).toBe(searching);
  });

  it("replaces the streamed text with the content of done", async () => {
    await mount();
    await ask();
    await sendBlocks(startBlock, delta("Draft text [9]."));

    await sendBlocks(done("Checked text."));

    expect(answer()).toBe("Checked text.");
  });
});

describe("the stop button", () => {
  it("is visible from sending until the answer ends", async () => {
    await mount();
    expect(stopButton()).toBeNull();

    // While the bot check runs.
    type("Hello?");
    await press();
    expect(stopButton()!.getAttribute("type")).toBe("button");
    await passBotCheck();
    for (const blocks of [[], [startBlock], [delta("No")]]) {
      await sendBlocks(...blocks);
      expect(stopButton()).not.toBeNull();
    }

    await sendBlocks(done("No."));

    expect(stopButton()).toBeNull();
  });

  it("goes when the answer fails", async () => {
    await mount();
    await ask();

    await sendBlocks(
      startBlock,
      block("error", {
        code: "ANSWER_FAILED",
        message: "We couldn't answer right now. Try again.",
        retryable: true,
      }),
    );

    expect(stopButton()).toBeNull();
  });

  it("stops the wait for the bot check", async () => {
    await mount();
    type("Hello?");
    await press();

    fireEvent.click(stopButton()!);
    await settle();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(stopButton()).toBeNull();
    expect(answer()).toBe("StoppedTry again");
    expect(document.activeElement).toBe(input());
  });

  it("stops the answer and keeps the text so far", async () => {
    await mount();
    await ask();
    await sendBlocks(startBlock, delta("Worn"));
    const signal = fetchMock.mock.calls[0][1]!.signal!;

    fireEvent.click(stopButton()!);
    await settle();

    expect(signal.aborted).toBe(true);
    expect(answer()).toBe("WornStoppedTry again");
    expect(stopButton()).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it("gives the focus to the input when the answer ends under it", async () => {
    await mount();
    await ask();
    stopButton()!.focus();

    await sendBlocks(startBlock, done("No."));

    expect(document.activeElement).toBe(input());
  });

  it("takes no focus from elsewhere when the answer ends", async () => {
    await mount();
    await ask();
    input().blur();

    await sendBlocks(startBlock, done("No."));

    expect(document.activeElement).toBe(document.body);
  });
});

describe("the citations of a finished answer", () => {
  const source = (
    citationNumber: number,
    documentName: string,
    page: number,
  ): ChatSource => ({
    citationNumber,
    documentName,
    page,
    excerpt: `Excerpt of ${documentName}.`,
  });
  const refunds = source(1, "refund-policy.pdf", 2);
  const shipping = source(2, "shipping-policy.pdf", 5);
  const warranty = source(1, "warranty.pdf", 3);

  function expectPanel(button: string, shown: ChatSource) {
    fireEvent.click(screen.getByRole("button", { name: button }));

    const panel = screen.getByRole("dialog", {
      name: shown.documentName,
      description: `Page ${shown.page}`,
    });
    expect(panel.textContent).toContain(shown.excerpt);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  }

  it("each open their own source, in each answer", async () => {
    await mount();
    await ask("First?");
    await sendBlocks(startBlock, done("A [1]. B [2].", [refunds, shipping]));
    await ask("Second?");
    await sendBlocks(startBlock, done("C [1].", [warranty]));
    expect(screen.queryByRole("dialog")).toBeNull();

    expectPanel("Source 2: shipping-policy.pdf, page 5", shipping);
    expectPanel("Source 1: warranty.pdf, page 3", warranty);
    expectPanel("Source 1: refund-policy.pdf, page 2", refunds);
  });
});

describe("a not_found answer", () => {
  const content = "I couldn't find this in the help documents.";

  it("shows the message and the support contact, not as an alert", async () => {
    await mount();
    await ask();

    await sendBlocks(startBlock, done(content, [], "not_found"));

    expect(shown(content)).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "support@northwind-outfitters.example" })
        .getAttribute("href"),
    ).toBe("mailto:support@northwind-outfitters.example");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is the only answer with the support contact", async () => {
    await mount();
    await ask();

    await sendBlocks(startBlock, done("Yes."));

    expect(screen.queryByRole("link")).toBeNull();
  });
});

const retryButton = () => screen.queryByRole("button", { name: "Try again" });
const retry = async () => {
  fireEvent.click(retryButton()!);
  await settle();
};
/** The next request is refused before the stream, as the server does. */
const refuseNext = (code: string, message: string, status: number) =>
  fetchMock.mockImplementationOnce(async () =>
    Response.json({ error: { code, message } }, { status }),
  );
const errorBlock = (code: string, message: string, retryable: boolean) =>
  block("error", { code, message, retryable });
const closeStream = async () => {
  stream.close();
  await settle();
};
const suggestionButtons = () =>
  suggestions.map((name) =>
    screen.getByRole<HTMLButtonElement>("button", { name }),
  );

describe.each([
  [
    "VISITOR_LIMIT",
    429,
    "You've reached today's question limit. Come back tomorrow.",
  ],
  [
    "DEMO_PAUSED",
    503,
    "The demo has reached its monthly budget. It will be back next month.",
  ],
])("a refusal by %s", (code, status, message) => {
  it("disables the input, the button and the suggestions, with the reason", async () => {
    await mount();
    refuseNext(code, message, status);

    await ask();

    expect(shown(message)).toBeDefined();
    expect(input().disabled).toBe(true);
    const described = input().getAttribute("aria-describedby")!;
    expect(document.getElementById(described)!.textContent).toBe(message);
    expect(sendButton().disabled).toBe(true);
    for (const button of suggestionButtons()) {
      expect(button.disabled).toBe(true);
    }
    expect(sentQuestions()).toEqual(["Hello?"]);
    expect(retryButton()).toBeNull();
  });

  it("takes the retry of an earlier answer away", async () => {
    await mount();
    await ask("First?");
    await sendBlocks(startBlock, done("Yes."));
    refuseNext(code, message, status);
    await ask("Second?");

    expect(input().disabled).toBe(true);
    expect(retryButton()).toBeNull();
  });
});

describe("a lost connection", () => {
  const mark = "Connection lost. This answer is incomplete.";

  it.each([
    ["with the partial text", [startBlock, delta("Worn")], "Worn"],
    ["without any text", [startBlock], ""],
  ])("is marked and offers a retry %s", async (_, blocks, text) => {
    await mount();
    await ask();
    await sendBlocks(...blocks);

    await closeStream();

    expect(answer()).toBe(`${text}${mark}Try again`);
    await retry();
    expect(sentBodies()[1]).toEqual({ question: "Hello?", conversationId });
    expect(answer()).toBe(searching);
    expect(document.activeElement).toBe(input());
  });
});

describe("an error that can be retried", () => {
  const message = "We couldn't answer right now. Try again.";

  it.each([
    [
      "an error event",
      async () => {
        await ask();
        await sendBlocks(
          startBlock,
          delta("Worn"),
          errorBlock("ANSWER_FAILED", message, true),
        );
      },
      message,
    ],
    [
      "an error before the stream",
      async () => {
        refuseNext("INTERNAL_ERROR", "Something went wrong. Try again.", 500);
        await ask();
      },
      "Something went wrong. Try again.",
    ],
    [
      "a response that is not the app's",
      async () => {
        fetchMock.mockImplementationOnce(
          async () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
        );
        await ask();
      },
      "Something went wrong. Try again.",
    ],
  ])("keeps the question after %s", async (_, fail, shown) => {
    await mount();

    await fail();

    expect(sentQuestions()).toEqual(["Hello?"]);
    expect(answer()).toBe(`${shown}Try again`);
    await retry();
    // Without a conversation there is a new token.
    if (widgets.length > 1) await passBotCheck();
    expect(sentBodies().map(({ question }) => question)).toEqual([
      "Hello?",
      "Hello?",
    ]);
    expect(sentQuestions()).toEqual(["Hello?"]);
  });

  it("offers it only under the latest answer", async () => {
    await mount();
    await ask("First?");
    await sendBlocks(startBlock, errorBlock("ANSWER_FAILED", message, true));
    await ask("Second?");

    expect(answer(0)).toBe(message);
    expect(retryButton()).toBeNull();
  });
});

describe("a service that is not available", () => {
  const message = "The assistant is not available right now.";

  it.each([
    [
      "an error event",
      async () => {
        await ask();
        await sendBlocks(
          startBlock,
          errorBlock("SERVICE_UNAVAILABLE", message, false),
        );
      },
    ],
    [
      "a refusal before the stream",
      async () => {
        refuseNext("SERVICE_UNAVAILABLE", message, 503);
        await ask();
      },
    ],
  ])("shows its message without retry after %s", async (_, fail) => {
    await mount();

    await fail();

    expect(answer()).toBe(message);
    expect(retryButton()).toBeNull();
    expect(input().disabled).toBe(false);
    type("Another?");
    expect(sendButton().disabled).toBe(false);
  });
});

describe("a failed bot check", () => {
  const message =
    "We couldn't verify your request. Reload the page and try again.";

  async function expectRetryWithTheQuestion() {
    expect(sentQuestions()).toEqual(["Hello?"]);
    expect(answer()).toBe(`${message}Try again`);
  }

  it("by the server shows the message and retries with a new token", async () => {
    await mount();
    refuseNext("BOT_CHECK_FAILED", message, 400);

    await ask();

    await expectRetryWithTheQuestion();
    await retry();
    await passBotCheck();
    expect(widgets).toHaveLength(2);
    expect(sentBodies()[1]).toEqual({
      question: "Hello?",
      turnstileToken: token,
    });
  });

  it("by a blocked script shows the message with retry", async () => {
    const turnstile = window.turnstile;
    vi.stubGlobal("turnstile", undefined);
    const block = async () => {
      const script = document.head.querySelector("script")!;
      fireEvent.error(script);
      await settle();
    };
    await mount();
    type("Hello?");
    await press();

    await block();

    await expectRetryWithTheQuestion();
    expect(fetchMock).not.toHaveBeenCalled();

    // The script arrives this time.
    await retry();
    vi.stubGlobal("turnstile", turnstile);
    fireEvent.load(document.head.querySelector("script")!);
    await settle();
    await passBotCheck();
    expect(sentBodies()).toEqual([
      { question: "Hello?", turnstileToken: token },
    ]);
  });
});

describe("an expired conversation", () => {
  it("says so, and a retry gets an answer in a new one", async () => {
    await mount();
    await ask("First?");
    await sendBlocks(startBlock, done("Yes."));
    refuseNext("NOT_FOUND", "The conversation was not found.", 404);

    await ask("Second?");

    expect(answer(1)).toBe(
      "This conversation has expired. Try again to start a new one.Try again",
    );
    await retry();
    await passBotCheck();
    expect(sentBodies()[2]).toEqual({
      question: "Second?",
      turnstileToken: token,
    });
    await sendBlocks(startBlock, done("Still yes."));
    expect(answer(1)).toBe("Still yes.");
  });
});

describe("a stopped answer", () => {
  it("keeps its partial text, marked, with a retry", async () => {
    await mount();
    await ask();
    await sendBlocks(startBlock, delta("Worn"));

    fireEvent.click(stopButton()!);
    await settle();

    expect(answer()).toBe("WornStoppedTry again");
    await retry();
    expect(sentBodies()[1]).toEqual({ question: "Hello?", conversationId });
    await sendBlocks(startBlock, done("Worn shoes stay."));
    expect(answer()).toBe("Worn shoes stay.");
  });
});

const region = () => screen.getByRole("status");
/** What the live region holds after each of its changes, from now on. */
function watchRegion() {
  const told: string[] = [];
  const node = region();
  new MutationObserver(() => told.push(node.textContent!)).observe(node, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return told;
}

describe("the live region", () => {
  it("is in the page, empty and alone, before a question", async () => {
    await mount();

    expect(region().textContent).toBe("");
    expect(
      document.querySelectorAll("[role=status], [role=alert], [aria-live]"),
    ).toHaveLength(1);
  });

  it("does not change as text arrives, and gets the answer once", async () => {
    await mount();
    const told = watchRegion();
    await ask();
    await sendBlocks(startBlock);

    await sendBlocks(delta("Worn "));
    await sendBlocks(delta("shoes stay."));
    expect(told).toEqual([searching]);

    await sendBlocks(done("Worn shoes stay."));
    expect(told).toEqual([searching, "Worn shoes stay."]);
  });

  it("gets an answer equal to the one before it", async () => {
    await mount();
    const told = watchRegion();
    await ask("First?");
    await sendBlocks(startBlock, done("Yes."));
    await ask("Second?");
    await sendBlocks(startBlock, done("Yes."));

    expect(told).toEqual([searching, "Yes.", searching, "Yes."]);
  });

  it("gets each status once, also of a retry", async () => {
    vi.useFakeTimers();
    await mount();
    const told = watchRegion();
    await ask();
    await settle(3000);
    fireEvent.click(stopButton()!);
    await settle();
    await retry();
    await passBotCheck();
    await closeStream();

    expect(told).toEqual([
      searching,
      slowStart,
      "Stopped",
      searching,
      "Connection lost. This answer is incomplete.",
    ]);
  });

  it("does not tell the search again after a slow start", async () => {
    vi.useFakeTimers();
    await mount();
    const told = watchRegion();
    await ask();
    await settle(3000);

    await sendBlocks(startBlock);
    await sendBlocks(delta("Worn "));
    await sendBlocks(done("Worn shoes stay."));

    expect(told).toEqual([searching, slowStart, "Worn shoes stay."]);
  });

  it.each([
    ["a finished answer", done("Boots too."), "Boots too."],
    ["a failure", errorBlock("ANSWER_FAILED", "No.", true), "No."],
  ])("tells %s once while a source is open", async (_, ending, text) => {
    await mount();
    await ask("First?");
    const source = {
      citationNumber: 1,
      documentName: "refund-policy.pdf",
      page: 2,
      excerpt: "Worn shoes stay.",
    };
    await sendBlocks(startBlock, done("Yes [1].", [source]));
    await ask("Second?");
    const outside = region();
    const told = watchRegion();
    const citation = screen.getByRole("button", { name: /^Source 1/ });
    citation.focus();
    fireEvent.click(citation);
    const dialog = screen.getByRole("dialog");
    // The page under a modal dialog is inert, so the region is in the dialog.
    const inside = within(dialog).getByRole("status");
    expect(inside.textContent).toBe("");

    await sendBlocks(startBlock, ending);

    expect(inside.textContent).toBe(text);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    expect(document.activeElement).toBe(citation);
    // Not a second time.
    expect(told.filter((value) => value !== "")).toEqual([]);
    expect(outside.textContent).toBe("");
  });

  it("tells nothing again in a source opened after the answer", async () => {
    await mount();
    await ask();
    const source = {
      citationNumber: 1,
      documentName: "refund-policy.pdf",
      page: 2,
      excerpt: "Worn shoes stay.",
    };
    await sendBlocks(startBlock, done("Yes [1].", [source]));

    fireEvent.click(screen.getByRole("button", { name: /^Source 1/ }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("status").textContent).toBe("");
  });

  it("gets the reason of a limit once", async () => {
    await mount();
    const told = watchRegion();
    refuseNext("VISITOR_LIMIT", "No more today.", 429);

    await ask();

    expect(told).toEqual([searching, "No more today."]);
  });
});

describe("the focus", () => {
  const lose = () =>
    sendBlocks(startBlock, errorBlock("ANSWER_FAILED", "No.", true));

  it("goes to the input when the retry button goes under it", async () => {
    await mount();
    await ask();
    await lose();
    retryButton()!.focus();

    await retry();

    expect(retryButton()).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it.each([
    ["the input", () => input()],
    ["the stop button", () => stopButton()!],
  ])("goes to the form when a limit finds it on %s", async (_, control) => {
    await mount();
    let refuse!: () => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          const error = { code: "DEMO_PAUSED", message: "Paused." };
          refuse = () => resolve(Response.json({ error }, { status: 503 }));
        }),
    );
    await ask();
    control().focus();

    refuse();
    await settle();

    expect(document.activeElement).toBe(
      screen.getByRole("form", { name: "Ask a question" }),
    );
  });
});

describe("new text", () => {
  const scrollTo = vi.fn();
  const viewport = 600;
  let height: number;

  beforeEach(() => {
    // jsdom lays nothing out: the page grows with each change of the text.
    height = viewport;
    scrollTo.mockReset();
    vi.stubGlobal("scrollTo", scrollTo);
    vi.stubGlobal("scrollY", 0);
    const page = document.documentElement;
    Object.defineProperty(page, "clientHeight", {
      configurable: true,
      get: () => viewport,
    });
    Object.defineProperty(page, "scrollHeight", {
      configurable: true,
      get: () => (height += 100),
    });
  });

  afterEach(() => {
    const page = document.documentElement as unknown as Record<string, unknown>;
    delete page.clientHeight;
    delete page.scrollHeight;
  });

  async function arrive(scrollY: () => number) {
    await mount();
    await ask();
    await sendBlocks(startBlock, delta("One"));
    scrollTo.mockClear();
    vi.stubGlobal("scrollY", scrollY());
    await sendBlocks(delta(" two"));
  }

  it("is scrolled to by a visitor at the bottom", async () => {
    // Where the bottom is at the next reading.
    await arrive(() => height + 100 - viewport);

    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, height);
  });

  it("does not move a visitor who reads further up", async () => {
    await arrive(() => 0);

    expect(scrollTo).not.toHaveBeenCalled();
  });
});
