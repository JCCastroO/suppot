import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  addEvent,
  type ControlledAnswer,
  controlAnswer,
  heldQuestion,
  limitMessage,
  openChat,
  partialText,
  sentMessages,
  slowStartTimeout,
  startEvent,
} from "../support/chat-states";

// The chat of `/` by keyboard and by screen reader (spec 10, "Accessibility"),
// and the scrolling to new text. The answers are given by the browser.

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

const excerpt = "Worn shoes cannot be returned.";
const content = "Worn shoes cannot be returned [1].";
/** As the screen reader is told it. */
const told = "Worn shoes cannot be returned (source 1).";
const citationName = "Source 1: refund-policy.pdf, page 2";
const doneEvent: [string, object] = [
  "done",
  {
    outcome: "answered",
    content,
    sources: [
      {
        citationNumber: 1,
        documentName: "refund-policy.pdf",
        page: 2,
        excerpt,
      },
    ],
  },
];
const searching = "Searching the documents...";

const answered: ControlledAnswer = {
  kind: "stream",
  events: [startEvent, doneEvent],
};
const held: ControlledAnswer = {
  kind: "stream",
  events: [startEvent],
  open: true,
};

/** Fails when the focused control shows no outline. */
async function expectVisibleFocus(page: Page) {
  const outline = await page.evaluate(() => {
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(
      document.activeElement!,
    );
    return { outlineStyle, outlineWidth, outlineColor };
  });

  expect(outline.outlineStyle).not.toBe("none");
  expect(parseFloat(outline.outlineWidth)).toBeGreaterThan(0);
  expect(outline.outlineColor).not.toBe("rgba(0, 0, 0, 0)");
}

/** Presses the key until the control has the focus, which must be visible. */
async function tabTo(page: Page, control: Locator, key = "Tab") {
  await expect(control).toBeVisible();
  for (let presses = 0; presses < 20; presses += 1) {
    await page.keyboard.press(key);
    if (await control.evaluate((node) => node === document.activeElement)) {
      await expectVisibleFocus(page);
      return;
    }
  }
  throw new Error(`${key} does not reach ${control}`);
}

const liveRegion = (page: Page) => page.getByRole("main").getByRole("status");

/** Keeps what the live region holds after each of its changes, from now on. */
async function watchLiveRegion(page: Page) {
  await expect(liveRegion(page)).toHaveCount(1);
  await liveRegion(page).evaluate((region) => {
    const log: string[] = [];
    (window as unknown as { told: string[] }).told = log;
    new MutationObserver(() => log.push(region.textContent!)).observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { told: string[] }).told);
}

test("the chat is used with the keyboard only", async ({ page }) => {
  await controlAnswer(page, answered, held, answered);
  await openChat(page);

  // Choose a suggestion.
  await tabTo(page, button(page, heldQuestion));
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await expectVisibleFocus(page);

  // Open its source and close it, with Escape and with the button.
  const citation = button(page, citationName);
  const panel = page.getByRole("dialog", { name: "refund-policy.pdf" });
  await tabTo(page, citation, "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(button(page, "Close")).toBeFocused();
  await expectVisibleFocus(page);
  await tabTo(
    page,
    panel.getByRole("region", { name: "Excerpt" }),
    "Shift+Tab",
  );
  await page.keyboard.press("Escape");
  // Gone from the page, not only closed: the browser tells of it a frame later.
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(citation).toBeFocused();
  await expectVisibleFocus(page);
  await page.keyboard.press("Enter");
  await expect(button(page, "Close")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(citation).toBeFocused();

  // Type and send.
  await tabTo(page, input(page));
  await page.keyboard.type("And boots?");
  await tabTo(page, button(page, "Send"));
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await expect.poll(() => sentMessages(page)).toHaveLength(2);

  // Stop.
  await tabTo(page, button(page, "Stop"));
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await expectVisibleFocus(page);
  await expect(button(page, "Stop")).toHaveCount(0);

  // Retry.
  await tabTo(page, button(page, "Try again"), "Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await expectVisibleFocus(page);
  await expect.poll(() => sentMessages(page)).toHaveLength(3);
  expect((await sentMessages(page))[2]).toMatchObject({
    question: "And boots?",
  });
  await expect(button(page, citationName)).toHaveCount(2);
});

test("a focused stop button that goes leaves the focus on the input", async ({
  page,
}) => {
  await controlAnswer(page, held);
  await openChat(page);
  await button(page, heldQuestion).click();
  await tabTo(page, button(page, "Stop"));
  await expect.poll(() => sentMessages(page)).toHaveLength(1);

  await addEvent(page, ...doneEvent);

  await expect(button(page, "Stop")).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expectVisibleFocus(page);
});

test("a limit that disables the focused input leaves the focus on the form", async ({
  page,
}) => {
  await controlAnswer(page, {
    kind: "refusal",
    status: 429,
    code: "VISITOR_LIMIT",
    message: limitMessage,
  });
  await openChat(page);
  const announced = await watchLiveRegion(page);

  await input(page).focus();
  await page.keyboard.type("Hello?");
  await page.keyboard.press("Enter");

  await expect(input(page)).toBeDisabled();
  await expect(
    page.getByRole("form", { name: "Ask a question" }),
  ).toBeFocused();
  await expectVisibleFocus(page);
  // The bot check is the real one, so the request is after it.
  await expect.poll(announced).toEqual([searching, limitMessage]);
});

test("the live region gets the finished answer once, and no part of it", async ({
  page,
}) => {
  await controlAnswer(page, held);
  await openChat(page);
  const announced = await watchLiveRegion(page);
  const exchanges = page.getByRole("listitem");

  for (const [index, question] of ["First?", "Second?"].entries()) {
    await input(page).fill(question);
    await page.keyboard.press("Enter");
    const exchange = exchanges.nth(index);
    await expect(exchange).toContainText(searching);
    await expect.poll(() => sentMessages(page)).toHaveLength(index + 1);
    const before = await announced();

    // Each is on the screen before the next, so each is a change of the page.
    await addEvent(page, "delta", { text: "Worn shoes " });
    await expect(exchange).toContainText("Worn shoes");
    await addEvent(page, "delta", { text: "cannot be returned [1]." });
    await expect(exchange).toContainText(content);
    expect(await announced()).toEqual(before);

    await addEvent(page, ...doneEvent);
    await expect(button(page, citationName)).toHaveCount(index + 1);
  }

  // The second answer is equal to the first, and is told again.
  expect(await announced()).toEqual([searching, told, searching, told]);
});

const failure = "We couldn't answer right now. Try again.";
const slowStart = "Waking up the demo. This can take a few seconds.";

for (const [name, answer, texts] of [
  ["a slow start", { kind: "no-response" }, [searching, slowStart]],
  [
    "a failure",
    {
      kind: "stream",
      events: [
        startEvent,
        ["error", { code: "ANSWER_FAILED", message: failure, retryable: true }],
      ],
    },
    [searching, failure],
  ],
  [
    "a lost connection",
    {
      kind: "stream",
      events: [startEvent, ["delta", { text: partialText }]],
    },
    [searching, "Connection lost. This answer is incomplete."],
  ],
  [
    "an expired conversation",
    {
      kind: "refusal",
      status: 404,
      code: "NOT_FOUND",
      message: "The conversation was not found.",
    },
    [searching, "This conversation has expired. Try again to start a new one."],
  ],
] as [string, ControlledAnswer, string[]][]) {
  test(`${name} is told once`, async ({ page }) => {
    await controlAnswer(page, answer);
    await openChat(page);
    const announced = await watchLiveRegion(page);

    await button(page, heldQuestion).click();

    await expect
      .poll(announced, { timeout: slowStartTimeout })
      .toEqual(texts);
    // Nothing else on the page is live, so nothing is told a second time.
    await expect(
      page.getByRole("main").locator("[role=alert], [aria-live]"),
    ).toHaveCount(0);
    await expect(liveRegion(page)).toHaveCount(1);
  });
}

for (const [name, ending, text] of [
  ["a finished answer", doneEvent, told],
  [
    "a failure",
    ["error", { code: "ANSWER_FAILED", message: failure, retryable: true }],
    failure,
  ],
] as [string, [string, object], string][]) {
  test(`${name} is told once while a source is open`, async ({ page }) => {
    await controlAnswer(page, answered, held);
    await openChat(page);
    await button(page, heldQuestion).click();
    await expect(button(page, citationName)).toHaveCount(1);
    await input(page).fill("And boots?");
    await page.keyboard.press("Enter");
    await expect.poll(() => sentMessages(page)).toHaveLength(2);
    const announced = await watchLiveRegion(page);
    await tabTo(page, button(page, citationName), "Shift+Tab");
    await page.keyboard.press("Enter");
    // The region that a modal dialog leaves live is the one inside it.
    const inside = page.locator("dialog:modal").getByRole("status");
    await expect(inside).toHaveText("");

    await addEvent(page, ...ending);

    await expect(inside).toHaveText(text);
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(button(page, citationName).first()).toBeFocused();
    // Not a second time, outside the dialog.
    expect((await announced()).filter(Boolean)).toEqual([]);
  });
}

test("the support contact is reached with the keyboard", async ({ page }) => {
  await controlAnswer(page, {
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
  });
  await openChat(page);
  await button(page, heldQuestion).click();
  await expect(input(page)).toBeFocused();

  await tabTo(
    page,
    page.getByRole("link", { name: "support@northwind-outfitters.example" }),
    "Shift+Tab",
  );
});

const lines = (count: number) => "A line of the answer.\n".repeat(count);
const scrollPosition = (page: Page) => page.evaluate(() => window.scrollY);
/** How far the page can still be scrolled down. */
const belowView = (page: Page) =>
  page.evaluate(() => {
    const { scrollHeight, clientHeight } = document.documentElement;
    return Math.round(scrollHeight - clientHeight - window.scrollY);
  });

test.describe("new text", () => {
  test.use({ viewport: { width: 390, height: 500 } });

  test.beforeEach(async ({ page }) => {
    await controlAnswer(page, held);
    await openChat(page);
    await button(page, heldQuestion).click();
    await expect.poll(() => sentMessages(page)).toHaveLength(1);
    await addEvent(page, "delta", { text: lines(30) });
    await expect(page.getByRole("listitem")).toContainText("A line");
  });

  test("is scrolled into view for a visitor at the bottom", async ({
    page,
  }) => {
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    const before = await scrollPosition(page);

    await addEvent(page, "delta", { text: lines(10) });

    await expect.poll(() => scrollPosition(page)).toBeGreaterThan(before);
    await expect.poll(() => belowView(page)).toBeLessThanOrEqual(1);
  });

  for (const [name, up] of [
    ["at the top", Number.MAX_SAFE_INTEGER],
    ["a little above the bottom", 40],
  ] as const) {
    test(`does not move a visitor ${name}`, async ({ page }) => {
      await page.evaluate((up) => {
        const bottom = document.documentElement.scrollHeight - innerHeight;
        window.scrollTo(0, Math.max(0, bottom - up));
      }, up);
      const before = await scrollPosition(page);

      await addEvent(page, "delta", { text: `${lines(10)}The end.` });
      await expect(page.getByRole("listitem")).toContainText("The end.");

      expect(await scrollPosition(page)).toBe(before);
    });
  }
});
