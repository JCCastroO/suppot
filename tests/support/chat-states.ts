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

/** To be called before the page is opened. */
export async function controlAnswer(
  page: Page,
  answer: ControlledAnswer,
): Promise<void> {
  await page.addInitScript((answer: ControlledAnswer) => {
    const realFetch = window.fetch.bind(window);

    window.fetch = async (input, init) => {
      if (input !== "/api/messages") return realFetch(input, init);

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
          for (const [name, data] of answer.events) {
            const block = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
            controller.enqueue(new TextEncoder().encode(block));
          }
          if (answer.open) onAbort((reason) => controller.error(reason));
          else controller.close();
        },
      });
      return new Response(body);
    };
  }, answer);
}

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

/** What shows that the chat has reached the state. */
const signOf: Record<ChatState, (page: Page) => Promise<void>> = {
  empty: (page) =>
    expect(page.getByRole("button", { name: heldQuestion })).toBeEnabled(),
  searching: (page) =>
    expect(page.getByText("Searching the documents...")).toBeVisible(),
  "slow start": (page) =>
    expect(
      page.getByText("Waking up the demo. This can take a few seconds."),
    ).toBeVisible(),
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
    await expect(page.getByText(limitMessage)).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Your question" }),
    ).toBeDisabled();
  },
  "connection lost": async (page) => {
    await expect(
      page.getByText("Connection lost. This answer is incomplete."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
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
