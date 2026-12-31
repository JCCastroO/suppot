import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import { resetDatabase } from "../support/e2e-database";
import { testTurnstileEnv } from "../support/turnstile-env";
import { refunds, uploadManual } from "../support/upload-manual";

// The chat of `/` (spec 10, ADR 0025). The widget is Cloudflare's own,
// so these tests need its script as well as its server.

const siteKey = testTurnstileEnv.TURNSTILE_SITE_KEY;
/** Cloudflare's public test site key that always asks for an interaction. */
const challengeSiteKey = "3x00000000000000000000FF";
const suggestion = "Can I return shoes I've already worn?";

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
// An exchange is a list item: its question, and then its answer.
const sentQuestions = (page: Page) =>
  page.getByRole("listitem").locator("> p:first-child");

/** The page once it can be used: its effect has added the Turnstile script. */
async function openChat(page: Page) {
  await page.goto("/");
  await expect(
    page.locator('script[src^="https://challenges.cloudflare.com/"]'),
  ).toBeAttached();
}

test("the build holds no site key, and the response holds it", async ({
  request,
}) => {
  // What `next build` of this run wrote, with the key set.
  const prerendered = readFileSync(
    join(__dirname, "../../.next/server/app/index.html"),
    "utf8",
  );
  const response = await (await request.get("/")).text();

  expect(prerendered).toContain("An AI support assistant");
  expect(prerendered).toContain("This is a demo with fictional data.");
  // The panel is left to the request, with the fallback in its place.
  expect(prerendered).toContain("Loading the chat...");
  expect(prerendered).not.toContain("<textarea");
  expect(prerendered).not.toContain(siteKey);

  expect(response).toContain(siteKey);
  expect(response).not.toContain(testTurnstileEnv.TURNSTILE_SECRET_KEY);
});

test("a question is accepted with a token of the real widget", async ({
  page,
}) => {
  await resetDatabase();
  await openChat(page);

  const answered = page.waitForResponse("**/api/messages");
  await page.getByRole("button", { name: suggestion }).click();
  const response = await answered;

  // The test gives no token: the widget made it, and the server had Cloudflare
  // check it.
  expect(response.request().postDataJSON()).toEqual({
    question: suggestion,
    turnstileToken: expect.stringMatching(/\S/),
  });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("text/event-stream");

  await expect(sentQuestions(page)).toHaveText([suggestion]);
  await expect(page.getByRole("button", { name: suggestion })).toHaveCount(0);
  await expectNoSeriousViolations(page);
});

test("Shift+Enter adds a line and Enter sends", async ({ page }) => {
  await resetDatabase();
  await openChat(page);

  await input(page).click();
  await page.keyboard.type("First line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Second line");
  await expect(input(page)).toHaveValue("First line\nSecond line");
  await expect(sentQuestions(page)).toHaveCount(0);

  const sent = page.waitForRequest("**/api/messages");
  await page.keyboard.press("Enter");

  expect((await sent).postDataJSON()).toMatchObject({
    question: "First line\nSecond line",
  });
  await expect(input(page)).toHaveValue("");
  await expect(sentQuestions(page)).toHaveText(["First line\nSecond line"]);
});

test("a question that is too long is explained and kept", async ({ page }) => {
  await openChat(page);
  const text = "a".repeat(501);

  await input(page).fill(text);

  await expect(page.getByText("501 / 500")).toBeVisible();
  await expect(
    page.getByText("Your question is too long to send."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await expect(input(page)).toHaveValue(text);
  await expectNoSeriousViolations(page);
});

test("a challenge of the widget is visible", async ({ page }) => {
  // The same server and widget, with the key that asks for an interaction.
  await page.route("/", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll(siteKey, challengeSiteKey);
    await route.fulfill({ response, body });
  });
  let sent = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/messages")) sent += 1;
  });
  await openChat(page);
  const widget = page.getByTestId("bot-check");
  // Nothing to show yet.
  await expect(widget).toBeHidden();

  await page.getByRole("button", { name: suggestion }).click();

  // The widget gives the container its size, unless something hides it.
  await expect(widget).toBeVisible({ timeout: 20_000 });
  expect((await widget.boundingBox())!.height).toBeGreaterThan(30);
  // It waits for the visitor.
  expect(sent).toBe(0);
});

test("an answer is read and its source opened, then a follow-up is answered", async ({
  page,
  baseURL,
}) => {
  await resetDatabase();
  await uploadManual(page, baseURL!);
  await openChat(page);
  const exchanges = page.getByRole("listitem");
  const citation = (index: number) =>
    exchanges
      .nth(index)
      .getByRole("button", { name: "Source 1: manual.pdf, page 2" });
  const answer = "This is an answer from the fake provider [1].";

  await input(page).fill("Do secret refunds for returned shoes take five days?");
  await page.keyboard.press("Enter");
  await expect(citation(0)).toBeVisible({ timeout: 20_000 });
  await expect(exchanges.nth(0)).toContainText(answer);

  await citation(0).click();
  const panel = page.getByRole("dialog", { name: "manual.pdf" });
  await expect(panel).toContainText("Page 2");
  await expect(panel.getByRole("region", { name: "Excerpt" })).toHaveText(
    refunds,
  );
  await expectNoSeriousViolations(page);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(citation(0)).toBeFocused();

  const sent = page.waitForRequest("**/api/messages");
  await input(page).fill("How many days do secret refunds take?");
  await page.keyboard.press("Enter");

  // The same conversation, which takes no new token.
  expect((await sent).postDataJSON()).toEqual({
    question: "How many days do secret refunds take?",
    conversationId: expect.any(String),
  });
  await expect(citation(1)).toBeVisible();
  await expect(exchanges.nth(1)).toContainText(answer);
  await expectNoSeriousViolations(page);
});
