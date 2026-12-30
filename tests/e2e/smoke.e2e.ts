import { expect, test } from "@playwright/test";

test("the home page answers 200", async ({ page }) => {
  const response = await page.goto("/");

  expect(response?.status()).toBe(200);
});

test("the app reaches the database of the run", async ({ request }) => {
  const response = await request.get("/api/health/ready");

  expect(response.status()).toBe(200);
});
