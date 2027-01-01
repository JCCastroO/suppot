import { expect, type Page } from "@playwright/test";

// Holds the chat of `/` in one state of spec 10. The fake provider answers at
// once and always the same, so the answer is given by the browser instead: its
// `fetch` of `/api/messages` is replaced. Nothing else is replaced, so the bot
// check is the real one. It imports nothing from src/ (ADR 0015).

/** What the browser gets for every question. */
export type ControlledAnswer =
  /** The request stays open, without a response. */
  | { kind: "no-response" }
  /** An error of the app before the stream. */
  | { kind: "refusal"; status: number; code: string; message: string }
  /** The events, and then the end of the stream unless it is held open. */
  | { kind: "stream"; events: [name: string, data: object][]; open?: boolean };

export const chatStates = [
  "empty",
  "searching",
  "slow start",
  "streaming",
  "answered",
  "not found",
  "limit reached",
  "connection lost",
] as const;

export type ChatState = (typeof chatStates)[number];

/** The question that `askSuggestion` sends. */
export const heldQuestion = "Can I return shoes I've already worn?";

export const partialText = "Worn shoes ";

export const limitMessage =
  "You've reached today's question limit. Come back tomorrow.";

const id = "4b0f4f0e-8f0a-4c1e-9a53-2f6f1d2b7c11";
export const startEvent: [string, object] = [
  "start",
  { conversationId: id, messageId: id },
];
const deltaEvent: [string, object] = ["delta", { text: partialText }];

/** What the replaced `fetch` keeps, on `window`. */
type Controlled = {
  /** The bodies of the requests, in the order sent. */
  sentMessages: object[];
  /** Adds an event to the latest stream that is held open. */
  addEvent: (name: string, data: object) => void;
};

/**
 * To be called before the page is opened. Each request gets the next answer,
 * and every one after the last gets the last.
 */
export async function controlAnswer(
  page: Page,
  ...answers: ControlledAnswer[]
): Promise<void> {
  await page.addInitScript((answers: ControlledAnswer[]) => {
    const realFetch = window.fetch.bind(window);
    const controlled = window as unknown as Controlled;
    controlled.sentMessages = [];

    window.fetch = async (input, init) => {
      if (input !== "/api/messages") return realFetch(input, init);

      const sent = controlled.sentMessages.push(
        JSON.parse(init!.body as string),
      );
      const answer = answers[Math.min(sent, answers.length) - 1];

      // As the real `fetch`: an abort ends the wait and breaks the body.
      const signal = init!.signal!;
      signal.throwIfAborted();
      const onAbort = (end: (reason: unknown) => void) =>
        signal.addEventListener("abort", () => end(signal.reason));

      if (answer.kind === "no-response") {
        return new Promise<Response>((_, reject) => onAbort(reject));
      }
      if (answer.kind === "refusal") {
        const { status, code, message } = answer;
        return Response.json({ error: { code, message } }, { status });
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const add = (name: string, data: object) => {
            const block = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
            controller.enqueue(new TextEncoder().encode(block));
          };
          for (const [name, data] of answer.events) add(name, data);

          if (answer.open) {
            controlled.addEvent = add;
            onAbort((reason) => controller.error(reason));
          } else controller.close();
        },
      });
      return new Response(body);
    };
  }, answers);
}

export const sentMessages = (page: Page) =>
  page.evaluate(() => (window as unknown as Controlled).sentMessages);

export const addEvent = (page: Page, name: string, data: object) =>
  page.evaluate(
    ([name, data]) => (window as unknown as Controlled).addEvent(name, data),
    [name, data] as const,
  );

/** Opens `/` once it can be used: its effect has added the Turnstile script. */
export async function openChat(page: Page): Promise<void> {
  await page.goto("/");
  await expect(
    page.locator('script[src^="https://challenges.cloudflare.com/"]'),
  ).toBeAttached();
}

export async function askSuggestion(page: Page): Promise<void> {
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
}

const answers: Record<Exclude<ChatState, "empty">, ControlledAnswer> = {
  searching: { kind: "stream", events: [startEvent], open: true },
  "slow start": { kind: "no-response" },
  streaming: { kind: "stream", events: [startEvent, deltaEvent], open: true },
  answered: {
    kind: "stream",
    events: [
      startEvent,
      [
        "done",
        {
          outcome: "answered",
          content: "Worn shoes cannot be returned [1].",
          sources: [
            {
              citationNumber: 1,
              documentName: "refund-policy.pdf",
              page: 2,
              excerpt: "Worn shoes cannot be returned.",
            },
          ],
        },
      ],
    ],
  },
  "not found": {
    kind: "stream",
    events: [
      startEvent,
      [
        "done",
        {
          outcome: "not_found",
          content: "I couldn't find this in the help documents.",
          sources: [],
        },
      ],
    ],
  },
  "limit reached": {
    kind: "refusal",
    status: 429,
    code: "VISITOR_LIMIT",
    message: limitMessage,
  },
  "connection lost": { kind: "stream", events: [startEvent, deltaEvent] },
};

/**
 * For a wait that includes a slow start. Its 3 seconds begin only when the real
 * bot check has given a token, which the app allows 10 seconds.
 */
export const slowStartTimeout = 15_000;

/** A paragraph on the screen, not the same text in the live region. */
export const onScreen = (page: Page, text: string) =>
  page.locator("main p:not([role=status] *)").filter({ hasText: text });

/** What shows that the chat has reached the state. */
const signOf: Record<ChatState, (page: Page) => Promise<void>> = {
  empty: (page) =>
    expect(page.getByRole("button", { name: heldQuestion })).toBeEnabled(),
  searching: (page) =>
    expect(onScreen(page, "Searching the documents...")).toBeVisible(),
  "slow start": (page) =>
    expect(
      onScreen(page, "Waking up the demo. This can take a few seconds."),
    ).toBeVisible({ timeout: slowStartTimeout }),
  streaming: async (page) => {
    await expect(page.getByRole("listitem")).toContainText(partialText);
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  },
  answered: (page) =>
    expect(
      page.getByRole("button", { name: "Source 1: refund-policy.pdf, page 2" }),
    ).toBeVisible(),
  "not found": (page) =>
    expect(
      page.getByRole("link", { name: "support@northwind-outfitters.example" }),
    ).toBeVisible(),
  "limit reached": async (page) => {
    await expect(onScreen(page, limitMessage)).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Your question" }),
    ).toBeDisabled();
  },
  "connection lost": async (page) => {
    await expect(
      onScreen(page, "Connection lost. This answer is incomplete."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** Opens `/` and leaves it in the state. Takes a page that was not opened. */
export async function holdChatState(
  page: Page,
  state: ChatState,
): Promise<void> {
  if (state === "empty") {
    await openChat(page);
  } else {
    await controlAnswer(page, answers[state]);
    await askSuggestion(page);
  }
  await signOf[state](page);
}
