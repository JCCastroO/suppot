import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  addEvent,
  type ControlledAnswer,
  controlAnswer,
  heldQuestion,
  holdChatState,
  onScreen,
  openChat,
  partialText,
  sentMessages,
  startEvent,
} from "../support/chat-states";
import { testTurnstileEnv } from "../support/turnstile-env";

// The look of the states that stop or fail an answer, at the width of a desktop
// (spec 10, the design in docs/design/chat). What a picture shows is compared
// by eye, in the pull request.

test.use({ viewport: { width: 1440, height: 900 } });

const ink = "rgb(26, 26, 23)";
const muted = "rgb(89, 91, 87)";
const error = "rgb(179, 38, 30)";
const highlight = "rgb(255, 225, 77)";
const soft = "rgb(244, 244, 240)";
const line = "rgb(217, 217, 211)";
const disabledInk = "rgb(95, 96, 91)";
/** Cloudflare's public test key that asks the visitor for an interaction. */
const challengeSiteKey = "3x00000000000000000000FF";
/** As a visitor writes one: it has places to break a line. */
const tooLongQuestion = "I bought a pair of trail shoes. ".repeat(17);
const citationName = "Source 1: refund-policy.pdf, page 2";

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
/** The border around the input and its buttons. */
const inputBox = (page: Page) => input(page).locator("..");
const composer = (page: Page) => page.locator("[data-composer]");
const retry = (page: Page) => page.getByRole("button", { name: "Try again" });
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const styleOf = (locator: Locator, property: string) =>
  locator.evaluate(
    (element, property) => getComputedStyle(element).getPropertyValue(property),
    property,
  );

/** How many elements of the chat have the colour of an error. */
const inErrorColour = (page: Page) =>
  page.getByRole("main").evaluate(
    (main, error) =>
      [...main.querySelectorAll("*")].filter((element) => {
        const style = getComputedStyle(element);
        return (
          style.color === error ||
          style.backgroundColor === error ||
          (style.borderTopWidth !== "0px" && style.borderTopColor === error)
        );
      }).length,
    error,
  );

/** Asks the suggested question, and gets the events as the whole answer. */
async function askAndGet(page: Page, ...answers: ControlledAnswer[]) {
  await controlAnswer(page, ...answers);
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
}

async function expectErrorStyle(page: Page, text: string) {
  const paragraph = onScreen(page, text);

  expect(await styleOf(paragraph, "color")).toBe(error);
  await expect(paragraph.locator('[data-icon="warning"]')).toBeVisible();
}

test("the slow start is marked as the search is", async ({ page }) => {
  await holdChatState(page, "slow start");
  const text = onScreen(page, "Waking up the demo.").locator("span");

  expect(await styleOf(text, "background-image")).toContain(highlight);
  expect(await styleOf(text, "animation-name")).toBe("sweep");

  await page.emulateMedia({ reducedMotion: "reduce" });

  expect(await styleOf(text, "animation-name")).toBe("none");
  expect(await styleOf(text, "background-size")).toBe("100% 100%");
});

test("not found is calm: a soft box for the contact, and no error", async ({
  page,
}) => {
  await holdChatState(page, "not found");
  const answer = onScreen(page, "I couldn't find this in the help documents.");
  const contact = onScreen(page, "You can ask our support team:");
  const card = contact.locator("..");

  expect(await inErrorColour(page)).toBe(0);
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("main").locator('[data-icon="warning"]'),
  ).toHaveCount(0);
  expect(await styleOf(answer, "color")).toBe(ink);
  expect(await styleOf(contact, "color")).toBe(ink);
  expect(await styleOf(card, "background-color")).toBe(soft);
  await expect(card.locator('[data-icon="mail"]')).toBeVisible();
  await expect(retry(page)).toHaveCount(0);
});

test("a limit gives its reason above an input that is off", async ({
  page,
}) => {
  await holdChatState(page, "limit reached");
  const reason = onScreen(page, "You've reached today's question limit.");
  const notice = reason.locator("..");
  const suggestion = page.getByRole("button", { name: heldQuestion });

  expect(await styleOf(notice, "background-color")).toBe(highlight);
  await expect(notice.locator('[data-icon="clock"]')).toBeVisible();
  const above = await boxOf(notice);
  expect(above.y + above.height).toBeLessThan((await boxOf(input(page))).y);
  expect(await styleOf(inputBox(page), "background-color")).toBe(soft);
  expect(await styleOf(inputBox(page), "border-top-color")).toBe(line);
  // Small rows, not the large ones of the empty state.
  expect((await boxOf(suggestion)).height).toBe(48);
  expect(await styleOf(suggestion, "color")).toBe(disabledInk);
  expect(await inErrorColour(page)).toBe(0);
});

test("a lost connection is an error under the text, with a retry", async ({
  page,
}) => {
  await holdChatState(page, "connection lost");

  await expectErrorStyle(page, "Connection lost. This answer is incomplete.");
  const text = onScreen(page, partialText.trim());
  expect(await styleOf(text, "color")).toBe(ink);
  await expect(retry(page).locator('[data-icon="retry"]')).toBeVisible();
});

test("a stopped answer is noted quietly", async ({ page }) => {
  await holdChatState(page, "streaming");

  await page.getByRole("button", { name: "Stop" }).click();

  expect(await styleOf(onScreen(page, "Stopped"), "color")).toBe(muted);
  expect(await inErrorColour(page)).toBe(0);
  await expect(retry(page).locator('[data-icon="retry"]')).toBeVisible();
});

test("an expired conversation is noted quietly", async ({ page }) => {
  await askAndGet(page, {
    kind: "refusal",
    status: 404,
    code: "NOT_FOUND",
    message: "No such conversation.",
  });

  const paragraph = onScreen(page, "This conversation has expired.");
  expect(await styleOf(paragraph, "color")).toBe(muted);
  expect(await inErrorColour(page)).toBe(0);
  await expect(retry(page)).toBeVisible();
});

test("a failed answer has the error style", async ({ page }) => {
  const message = "We couldn't answer right now. Try again.";
  await askAndGet(page, {
    kind: "stream",
    events: [
      startEvent,
      ["error", { code: "ANSWER_FAILED", message, retryable: true }],
    ],
  });

  await expectErrorStyle(page, message);
  await expect(retry(page)).toBeVisible();
});

test("a refused bot check has the error style", async ({ page }) => {
  const message =
    "We couldn't verify your request. Reload the page and try again.";
  await askAndGet(page, {
    kind: "refusal",
    status: 403,
    code: "BOT_CHECK_FAILED",
    message,
  });

  await expectErrorStyle(page, message);
  await expect(retry(page)).toBeVisible();
});

test("a too-long question is marked, explained and shown in full", async ({
  page,
}) => {
  await openChat(page);

  await input(page).fill(tooLongQuestion);

  expect(await styleOf(inputBox(page), "border-top-color")).toBe(error);
  expect(await styleOf(inputBox(page), "border-top-width")).toBe("2px");
  const reason = page.getByText("Your question is too long to send.");
  const count = page.getByText(`${tooLongQuestion.trim().length} / 500`);
  expect(await styleOf(reason, "color")).toBe(error);
  // In one row, the count at the right edge of the input.
  const [left, right] = [await boxOf(reason), await boxOf(count)];
  const box = await boxOf(inputBox(page));
  expect(right.y).toBe(left.y);
  expect(right.x + right.width).toBeCloseTo(box.x + box.width, 0);
  const hidden = await input(page).evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(hidden).toBeLessThanOrEqual(0);

  // Without the room for it, the input does not grow.
  await page.setViewportSize({ width: 1440, height: 700 });
  expect((await boxOf(input(page))).height).toBeLessThan(100);
});

test("a citation is not under the composer of a too-long question", async ({
  page,
}) => {
  const lines = "A line of the answer.\n".repeat(40);
  await controlAnswer(page, {
    kind: "stream",
    events: [startEvent],
    open: true,
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  await expect.poll(() => sentMessages(page)).toHaveLength(1);
  await addEvent(page, "done", {
    outcome: "answered",
    content: `${lines}Cited [1].\n${lines}`,
    sources: [
      {
        citationNumber: 1,
        documentName: "refund-policy.pdf",
        page: 2,
        excerpt: "Worn shoes.",
      },
    ],
  });
  const citation = page.getByRole("button", { name: citationName });
  await expect(citation).toBeAttached();
  await input(page).fill(tooLongQuestion);
  // Just behind the top of the composer.
  const { y } = await boxOf(composer(page));
  await citation.evaluate((element, y) => {
    window.scrollBy(0, element.getBoundingClientRect().top - y - 3);
  }, y);
  expect((await boxOf(citation)).y).toBeGreaterThan(y);

  await page.keyboard.press("Shift+Tab");

  await expect(citation).toBeFocused();
  const chip = await boxOf(citation);
  expect(chip.y).toBeGreaterThanOrEqual(0);
  expect(chip.y + chip.height).toBeLessThanOrEqual(
    (await boxOf(composer(page))).y,
  );
});

test("a challenge is above the input, and the page scrolls clear of it", async ({
  page,
}) => {
  // As in chat-page.e2e.ts: the same widget, with a key that asks.
  await page.route("/", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll(
      testTurnstileEnv.TURNSTILE_SITE_KEY,
      challengeSiteKey,
    );
    await route.fulfill({ response, body });
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  const widget = page.getByTestId("bot-check");
  await expect(widget).toBeVisible({ timeout: 20_000 });
  const label = page.getByText("Your question", { exact: true });

  const challenge = await boxOf(widget);
  expect(challenge.y + challenge.height).toBeLessThanOrEqual(
    (await boxOf(label)).y,
  );
  expect(challenge.x).toBe((await boxOf(label)).x);

  // The tallest composer: with a too-long question too.
  await input(page).fill(tooLongQuestion);
  await input(page).blur();

  // The height of the composer is measured after it changes.
  await expect
    .poll(async () => {
      const padding = await styleOf(
        page.locator("html"),
        "scroll-padding-bottom",
      );
      return parseFloat(padding) - (await boxOf(composer(page))).height;
    })
    .toBeGreaterThanOrEqual(0);
});
