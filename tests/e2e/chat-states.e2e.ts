import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import {
  askSuggestion,
  chatStates,
  controlAnswer,
  heldQuestion,
  holdChatState,
  limitMessage,
  onScreen,
  openChat,
  partialText,
  sentMessages,
  startEvent,
} from "../support/chat-states";
import { resetDatabase } from "../support/e2e-database";

// The failure and limit states of `/` (specs 09 and 10).

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
const retry = (page: Page) => page.getByRole("button", { name: "Try again" });
const botCheckFailed =
  "We couldn't verify your request. Reload the page and try again.";
// The server's answer when no document covers the question, as here.
const notFound = "I couldn't find this in the help documents.";

for (const state of chatStates) {
  test(`the state "${state}" has no serious accessibility problem`, async ({
    page,
  }) => {
    await holdChatState(page, state);

    await expectNoSeriousViolations(page);
  });
}

test("a limit disables the input and the suggestions", async ({ page }) => {
  await holdChatState(page, "limit reached");

  await expect(input(page)).toBeDisabled();
  await expect(input(page)).toHaveAccessibleDescription(limitMessage);
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await expect(page.getByRole("button", { name: heldQuestion })).toBeDisabled();
  await expect(retry(page)).toHaveCount(0);
});

test("a stopped answer keeps its text and offers a retry", async ({ page }) => {
  await holdChatState(page, "streaming");

  await page.getByRole("button", { name: "Stop" }).click();

  await expect(page.getByRole("listitem")).toContainText(partialText);
  await expect(onScreen(page, "Stopped")).toBeVisible();
  await expect(retry(page)).toBeVisible();
  await expectNoSeriousViolations(page);
});

test("an error that can be retried is retried with the keyboard", async ({
  page,
}) => {
  const message = "We couldn't answer right now. Try again.";
  await controlAnswer(page, {
    kind: "stream",
    events: [
      startEvent,
      ["error", { code: "ANSWER_FAILED", message, retryable: true }],
    ],
  });
  await askSuggestion(page);
  const failure = onScreen(page, message);
  await expect(failure).toBeVisible();
  await expectNoSeriousViolations(page);

  await retry(page).focus();
  await page.keyboard.press("Enter");

  await expect(input(page)).toBeFocused();
  await expect.poll(() => sentMessages(page)).toHaveLength(2);
  await expect(failure).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("a script and an image of an answer are not rendered", async ({
  page,
}) => {
  const content = [
    '<script>alert("script")</script>',
    '<img src="/injected.png" onerror="alert(1)">',
    "![diagram](/injected-markdown.png)",
  ].join("\n");
  await controlAnswer(page, {
    kind: "stream",
    events: [
      startEvent,
      ["delta", { text: content }],
      ["done", { outcome: "answered", content, sources: [] }],
    ],
  });
  let dialogs = 0;
  page.on("dialog", (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  const images: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("injected")) images.push(request.url());
  });

  await askSuggestion(page);

  // As text, and as nothing else.
  const exchange = page.getByRole("listitem");
  await expect(exchange).toContainText('<img src="/injected.png"');
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await expect(exchange.locator("img, script")).toHaveCount(0);
  // A request of an element is made before one that comes after it.
  await page.evaluate(() => fetch("/api/health"));
  expect(dialogs).toBe(0);
  expect(images).toEqual([]);
});

test("a blocked bot check script is reported, and a retry works", async ({
  page,
}) => {
  await resetDatabase();
  const cloudflare = "https://challenges.cloudflare.com/**";
  await page.route(cloudflare, (route) => route.abort());
  await page.goto("/");

  await page.getByRole("button", { name: heldQuestion }).click();

  await expect(onScreen(page, botCheckFailed)).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText(heldQuestion);
  await expectNoSeriousViolations(page);

  await page.unroute(cloudflare);
  await retry(page).click();

  await expect(onScreen(page, notFound)).toBeVisible({ timeout: 20_000 });
});

test("an expired conversation is retried in a new one", async ({
  page,
  context,
}) => {
  await resetDatabase();
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  await expect(onScreen(page, notFound)).toBeVisible({ timeout: 20_000 });

  // Without its cookie, the visitor no longer owns the conversation.
  await context.clearCookies();
  await input(page).fill("And boots?");
  await page.keyboard.press("Enter");

  await expect(
    onScreen(
      page,
      "This conversation has expired. Try again to start a new one.",
    ),
  ).toBeVisible();
  await expectNoSeriousViolations(page);

  const sent = page.waitForRequest("**/api/messages");
  await retry(page).click();

  expect((await sent).postDataJSON()).toEqual({
    question: "And boots?",
    turnstileToken: expect.stringMatching(/\S/),
  });
  await expect(onScreen(page, notFound)).toHaveCount(2, { timeout: 20_000 });
});
