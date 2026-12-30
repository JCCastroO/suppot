import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import { fakeAdminPassword } from "../support/admin-env";
import { insertDocument, resetDatabase } from "../support/e2e-database";

// The delete on /admin/documents against the built server (spec 07).

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.12" } });

const main = (page: Page) => page.getByRole("main");
const documents = (page: Page) => main(page).getByRole("listitem");
const deleteButton = (page: Page) =>
  main(page).getByRole("button", { name: "Delete manual.pdf" });
const dialog = (page: Page) => page.getByRole("dialog");
const cancelButton = (page: Page) =>
  dialog(page).getByRole("button", { name: "Cancel" });
const confirmButton = (page: Page) =>
  dialog(page).getByRole("button", { name: "Delete" });
const heading = (page: Page) =>
  main(page).getByRole("heading", { name: "Uploaded files" });

async function signIn(page: Page) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");
}

/** Tabs from the top of the page to the button, and opens its dialog. */
async function openDialog(page: Page) {
  // Not from the start of the page: after a sign-in, the focus may be anywhere.
  await page.getByRole("button", { name: "Log out" }).focus();
  // Past the upload: its file field and its button.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(deleteButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
}

test.beforeEach(async () => {
  await resetDatabase();
  await insertDocument({ name: "scan.pdf", status: "failed" });
  // The newest, so the first of the list.
  await insertDocument({ name: "manual.pdf", status: "ready", pageCount: 3 });
});

test("deletes a document with the keyboard only", async ({ page }) => {
  const deletes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "DELETE") deletes.push(request.url());
  });
  await signIn(page);
  await expect(documents(page)).toHaveCount(2);
  // Gone after a reload.
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));

  await openDialog(page);
  await expect(dialog(page)).toContainText("Delete manual.pdf?");
  await expect(dialog(page)).toContainText(
    "It will no longer be used in new answers. Past conversations keep the excerpts they quoted.",
  );
  await expect(cancelButton(page)).toBeFocused();
  await expectNoSeriousViolations(page);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(deleteButton(page)).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(cancelButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
  await expect(deleteButton(page)).toBeFocused();
  expect(deletes).toEqual([]);

  await page.keyboard.press("Enter");
  await expect(cancelButton(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirmButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(documents(page)).toHaveCount(1);
  await expect(documents(page)).toContainText("scan.pdf");
  await expect(main(page).getByText("manual.pdf was deleted.")).toBeVisible();
  await expect(heading(page)).toBeFocused();
  expect(deletes).toHaveLength(1);
  expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
  await expectNoSeriousViolations(page);

  await page.reload();
  await expect(documents(page)).toHaveCount(1);
  await expect(documents(page)).toContainText("scan.pdf");
});

test("stays open while the request runs, also on Escape", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/documents/*", async (route) => {
    await held;
    await route.fallback();
  });
  await signIn(page);
  await openDialog(page);

  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");

  await expect(dialog(page).getByRole("status")).toHaveText("Deleting…");
  await expect(confirmButton(page)).toBeDisabled();
  // Twice: a browser may close a dialog on the second Escape in a row.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeVisible();
  await expect(confirmButton(page)).toBeFocused();
  await expectNoSeriousViolations(page);

  release();
  await expect(dialog(page)).toHaveCount(0);
  await expect(documents(page)).toHaveCount(1);
});

test("removes a document that was already deleted", async ({ page }) => {
  await signIn(page);
  await expect(documents(page)).toHaveCount(2);
  await openDialog(page);
  await resetDatabase();

  await confirmButton(page).click();

  await expect(
    main(page).getByText("This document no longer exists."),
  ).toBeVisible();
  await expect(documents(page)).toHaveCount(1);
  await expect(heading(page)).toBeFocused();
});
