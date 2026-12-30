import { expect, test } from "@playwright/test";

import { fakeAdminPassword } from "../support/admin-env";
import { insertDocument, resetDatabase } from "../support/e2e-database";

// The server and the tests use the same database (ADR 0019).

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.7" } });

test("the app lists the documents that a test inserted", async ({ page }) => {
  await resetDatabase();
  // The reset removes what an earlier test, or this one, left behind.
  await insertDocument({ name: "old.pdf", status: "ready", pageCount: 3 });
  await resetDatabase();
  const id = await insertDocument({
    name: "scan.pdf",
    status: "failed",
    errorCode: "NO_TEXT_FOUND",
  });

  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");

  const response = await page.request.get("/api/documents");

  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject([
    { id, name: "scan.pdf", status: "failed", errorCode: "NO_TEXT_FOUND" },
  ]);
});
