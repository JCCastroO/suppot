import { expect, type Page } from "@playwright/test";

/**
 * Asks in the chat while there are no documents, so that the reply is "not
 * found". Returns when the reply is shown, which is after it is saved.
 */
export async function askWithoutDocuments(chat: Page, question: string) {
  await chat.goto("/");
  await expect(
    chat.locator('script[src^="https://challenges.cloudflare.com/"]'),
  ).toBeAttached();
  await chat.getByRole("textbox", { name: "Your question" }).fill(question);
  await chat.keyboard.press("Enter");
  await expect(
    chat.getByRole("listitem").getByText("I couldn't find this"),
  ).toBeVisible();
}
