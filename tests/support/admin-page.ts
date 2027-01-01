// What the end-to-end tests of the admin pages of spec 12 do in a browser.
import { expect, type Locator, type Page } from "@playwright/test";

import { expectNoSeriousViolations } from "./accessibility";
import { fakeAdminPassword } from "./admin-env";

export const main = (page: Page) => page.getByRole("main");

export const link = (page: Page, name: string) =>
  page.getByRole("link", { name, exact: true });

export async function signIn(page: Page) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");
}

/** Tabs until the link has the focus, and follows it. */
export async function follow(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 60; presses++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((node) => node === document.activeElement)) {
      return page.keyboard.press("Enter");
    }
  }
  throw new Error("The keyboard did not reach the link");
}

export async function expectNoViolations(page: Page) {
  const { violations } = await expectNoSeriousViolations(page);
  expect(violations).toEqual([]);
}
