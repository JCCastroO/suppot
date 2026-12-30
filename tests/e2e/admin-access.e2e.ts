import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import { fakeAdminPassword } from "../support/admin-env";

// Signing in and out (spec 06). The server counts failed attempts per IP, so
// each test sends an address of its own, from the range for documentation.

const useAddress = (lastPart: number) =>
  test.use({
    extraHTTPHeaders: { "x-forwarded-for": `192.0.2.${lastPart}` },
  });

// A password field has no role, and getByLabel also finds hidden pages.
const passwordField = (page: Page) =>
  page.getByLabel("Password").filter({ visible: true });
const signInButton = (page: Page) =>
  page.getByRole("button", { name: "Sign in" });
const documentsHeading = (page: Page) =>
  page.getByRole("heading", { name: "Documents" });
// Inside <main>: Next.js has an empty alert of its own for route changes.
const alert = (page: Page) => page.getByRole("main").getByRole("alert");

async function signIn(page: Page, password: string) {
  await passwordField(page).fill(password);
  await signInButton(page).click();
}

/** The values of all password fields, also of a page kept hidden. */
const typedPasswords = (page: Page) =>
  page
    .locator('input[type="password"]')
    .evaluateAll((inputs) => inputs.map((i) => (i as HTMLInputElement).value));

test.describe("the correct password", () => {
  useAddress(1);

  test("opens the documents page with the keyboard only", async ({ page }) => {
    await page.goto("/admin/login");

    await page.keyboard.press("Tab");
    await expect(passwordField(page)).toBeFocused();
    await page.keyboard.type(fakeAdminPassword);
    await page.keyboard.press("Tab");
    await expect(signInButton(page)).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL("/admin/documents");
    await expect(documentsHeading(page)).toBeVisible();
    // The login page stays in the DOM, hidden, without the password.
    expect((await typedPasswords(page)).filter(Boolean)).toEqual([]);
    await expectNoSeriousViolations(page);
  });
});

test.describe("a wrong password", () => {
  useAddress(2);

  test("stays on the login page with one message and an empty field", async ({
    page,
  }) => {
    await page.goto("/admin/login");
    await expectNoSeriousViolations(page);

    await signIn(page, "a wrong password");

    await expect(alert(page)).toHaveText("Incorrect password.");
    await expect(alert(page)).toHaveCount(1);
    await expect(page).toHaveURL("/admin/login");
    await expect(passwordField(page)).toHaveValue("");
    await expectNoSeriousViolations(page);
  });
});

test.describe("the sixth attempt", () => {
  useAddress(3);

  test("is blocked, even with the correct password", async ({ page }) => {
    await page.goto("/admin/login");
    for (let attempt = 1; attempt <= 5; attempt++) {
      await signIn(page, "a wrong password");
      await expect(alert(page)).toHaveText("Incorrect password.");
    }

    await signIn(page, fakeAdminPassword);

    await expect(alert(page)).toHaveText(
      "Too many attempts. Try again in 15 minutes.",
    );
    await expect(page).toHaveURL("/admin/login");
  });
});

test.describe("signing out", () => {
  useAddress(4);

  test("ends the session, also for the Back button", async ({ page }) => {
    await page.goto("/admin/login");
    await signIn(page, "a wrong password");
    await expect(alert(page)).toBeVisible();
    await signIn(page, fakeAdminPassword);
    await expect(documentsHeading(page)).toBeVisible();

    await page.getByRole("button", { name: "Log out" }).click();

    await expect(page).toHaveURL("/admin/login");
    await expect(signInButton(page)).toBeVisible();
    await expect(documentsHeading(page)).toBeHidden();
    expect((await typedPasswords(page)).filter(Boolean)).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);

    // Also records a heading that is visible for a moment only.
    await page.evaluate(() => {
      new MutationObserver(() => {
        const shown = [...document.querySelectorAll("h1")].some(
          (h1) => h1.textContent === "Documents" && h1.checkVisibility(),
        );
        if (shown) sessionStorage.setItem("documents-shown", "yes");
      }).observe(document, { subtree: true, childList: true, attributes: true });
    });
    await page.goBack();

    await expect(page).toHaveURL("/admin/login");
    await expect(signInButton(page)).toBeVisible();
    await expect(documentsHeading(page)).toBeHidden();
    expect(
      await page.evaluate(() => sessionStorage.getItem("documents-shown")),
    ).toBeNull();

    await page.goto("/admin/documents");

    await expect(page).toHaveURL("/admin/login");
    await expect(documentsHeading(page)).toBeHidden();
  });
});

test.describe("signed out", () => {
  useAddress(5);

  test("opening the documents page ends on the login page", async ({
    page,
  }) => {
    const response = await page.request.get("/admin/documents");
    const body = await response.text();
    expect(body).toContain("Loading…");
    expect(body).not.toContain("Documents");
    expect(body).not.toContain("Log out");

    await page.goto("/admin/documents");

    await expect(page).toHaveURL("/admin/login");
    await expect(signInButton(page)).toBeVisible();
  });
});
