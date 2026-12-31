import { expect, type Page } from "@playwright/test";

import { fakeAdminPassword } from "./admin-env";
import { buildPdf } from "./build-pdf";

/** The one line of page 2 of the manual. */
export const refunds =
  "Secret refunds for returned shoes take five working days.";

/** Signs in as the admin and uploads `manual.pdf`. */
export async function uploadManual(page: Page, baseURL: string) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");

  const response = await page.request.post("/api/documents", {
    headers: { origin: new URL(baseURL).origin },
    multipart: {
      file: {
        name: "manual.pdf",
        mimeType: "application/pdf",
        // The answer is on page 2, so that the page is not right by chance.
        buffer: Buffer.from(
          buildPdf([["Bananas grow in warm climates."], [refunds]]),
        ),
      },
    },
  });
  expect(response.status()).toBe(201);
}
