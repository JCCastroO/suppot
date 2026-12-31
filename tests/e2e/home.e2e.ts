import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";

// The public page at `/` (spec 10). Its headers are checked in
// admin-headers.e2e.ts.

test("shows the intro and the demo notice", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Suppot");
  await expect(
    page.getByText(
      "An AI support assistant that answers from help documents and cites its sources.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This is a demo with fictional data. Please do not share personal information.",
    ),
  ).toBeVisible();
});

test("describes itself as a demo and may be indexed", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("Suppot: demo of an AI support assistant");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    "A demo of Suppot, an AI support assistant that answers from help documents and cites its sources. All data is fictional.",
  );
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
});

/** The first family of the body, and whether the browser loaded its file. */
const bodyFont = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    const unquoted = (name: string) => name.replaceAll('"', "");
    const family = unquoted(
      getComputedStyle(document.body).fontFamily.split(",")[0],
    );
    const loaded = [...document.fonts].some(
      (font) => unquoted(font.family) === family && font.status === "loaded",
    );
    return { family, loaded };
  });

for (const path of ["/", "/admin/login"]) {
  test(`${path} uses the local Geist font`, async ({ page }) => {
    await page.goto(path);

    expect(await bodyFont(page)).toEqual({ family: "geistSans", loaded: true });
  });
}

test("has no serious accessibility violation", async ({ page }) => {
  await page.goto("/");

  await expectNoSeriousViolations(page);
});
