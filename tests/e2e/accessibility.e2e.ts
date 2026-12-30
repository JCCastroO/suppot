import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";

// Checks the helper itself, on content given to the browser.

const setContent = (page: Page, body: string) =>
  page.setContent(
    `<!doctype html><html lang="en"><head><title>Page</title></head><body>${body}</body></html>`,
  );

const inMain = (content: string) => `<main><h1>Title</h1>${content}</main>`;

test.describe("the accessibility helper", () => {
  test("passes on content without violations", async ({ page }) => {
    await setContent(page, inMain("<p>Text</p>"));

    await expectNoSeriousViolations(page);
  });

  test("passes on a violation that is only moderate", async ({ page }) => {
    // No main landmark and text outside every landmark.
    await setContent(page, "<h1>Title</h1><p>Text</p>");

    await expectNoSeriousViolations(page);
  });

  test("fails on a critical violation", async ({ page }) => {
    await setContent(page, inMain('<img src="data:,">'));

    await expect(expectNoSeriousViolations(page)).rejects.toThrow(
      "image-alt (critical)",
    );
  });

  test("fails on a serious violation", async ({ page }) => {
    await setContent(page, inMain('<a href="/somewhere"></a>'));

    await expect(expectNoSeriousViolations(page)).rejects.toThrow(
      "link-name (serious)",
    );
  });
});
