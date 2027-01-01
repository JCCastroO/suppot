import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import { fakeAdminPassword } from "../support/admin-env";
import {
  insertDocument,
  markDocumentReady,
  resetDatabase,
} from "../support/e2e-database";

// The list of documents on /admin/documents (spec 07).

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.8" } });

const documents = (page: Page) =>
  page.getByRole("main").getByRole("listitem");
const connectionError = (page: Page) =>
  page.getByRole("main").getByRole("alert");
const retryButton = (page: Page) =>
  page.getByRole("button", { name: "Try again" });
const logOutButton = (page: Page) =>
  page.getByRole("button", { name: "Log out" });

async function signIn(page: Page) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");
}

test.beforeEach(async () => {
  await resetDatabase();
});

test("says that there are no documents", async ({ page }) => {
  await signIn(page);

  await expect(page.getByText("No documents yet.")).toBeVisible();
  await expectNoSeriousViolations(page);
});

test("shows each document and its status", async ({ page }) => {
  await insertDocument({ name: "manual.pdf", status: "ready", pageCount: 3 });
  await insertDocument({
    name: "scan.pdf",
    status: "failed",
    errorCode: "NO_TEXT_FOUND",
  });
  await insertDocument({ name: "new.pdf", status: "processing" });

  await signIn(page);

  // Newest first.
  await expect(documents(page)).toContainText([
    "new.pdf",
    "scan.pdf",
    "manual.pdf",
  ]);
  await expect(documents(page)).toContainText([
    "Processing",
    "We couldn't read any text. The file may be a scan.",
    "3 pages",
  ]);
  await expectNoSeriousViolations(page);
});

test("follows a document until it is ready, without a reload", async ({
  page,
}) => {
  const id = await insertDocument({ name: "new.pdf", status: "processing" });
  await signIn(page);
  await expect(documents(page)).toContainText("Processing");

  await page.reload();
  await expect(documents(page)).toContainText("Processing");

  // Gone after a reload.
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));
  await markDocumentReady(id, 4);

  await expect(documents(page)).toContainText("Ready", { timeout: 10_000 });
  await expect(documents(page)).toContainText("4 pages");
  expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
});

test("sends the admin to the login page when the session ends", async ({
  page,
}) => {
  await insertDocument({ name: "new.pdf", status: "processing" });
  await signIn(page);
  await expect(documents(page)).toContainText("Processing");

  await page.context().clearCookies();

  await expect(page).toHaveURL("/admin/login", { timeout: 10_000 });
});

test("retries and logs out with the keyboard", async ({ page }) => {
  await insertDocument({ name: "manual.pdf", status: "ready", pageCount: 3 });
  await page.route("**/api/documents", (request) => request.abort());
  await signIn(page);
  await expect(connectionError(page)).toHaveText(
    "We couldn't reach the server. Check your connection and try again.",
  );
  await expectNoSeriousViolations(page);
  await page.unroute("**/api/documents");

  // Not from the start of the page: after a sign-in, the focus may be anywhere.
  await logOutButton(page).focus();
  // Past the upload: its file field and its button.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(retryButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(documents(page)).toContainText("manual.pdf");
  await expect(connectionError(page)).toHaveCount(0);

  await page.reload();
  await expect(documents(page)).toContainText("manual.pdf");
  // The links of the admin pages come first.
  for (const name of [
    "Documents",
    "Conversations",
    "Unanswered questions",
  ]) {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name })).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(logOutButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL("/admin/login");
});
