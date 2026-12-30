import { expect, type Page, test } from "@playwright/test";

import { fakeAdminPassword } from "../support/admin-env";
import { appRoutes, isAdmin } from "../support/app-routes";

// Every admin page redirects without a session (spec 06, ADR 0017). The pages
// are found, not listed. tests/admin-protection.test.ts checks the rest.

const pages = appRoutes().filter((r) => r.kind === "page" && isAdmin(r));

/** Signs in and then changes one character of the session cookie. */
async function editedSession(page: Page) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Without a session that works, an edited one would prove nothing.
  await expect(page).toHaveURL("/admin/documents");

  const [cookie] = await page.context().cookies();
  expect(cookie.name).toBe("admin_session");
  const middle = Math.floor(cookie.value.length / 2);
  const other = cookie.value[middle] === "A" ? "B" : "A";
  const value =
    cookie.value.slice(0, middle) + other + cookie.value.slice(middle + 1);
  await page.context().addCookies([{ ...cookie, value }]);

  return `${cookie.name}=${value}`;
}

/** The redirect is an HTTP one, or inside the stream of a 200 (ADR 0017). */
async function expectRedirect(page: Page, path: string, cookie = "") {
  const response = await page.request.get(path, {
    maxRedirects: 0,
    headers: { cookie },
  });
  const body = await response.text();

  if (response.status() >= 300 && response.status() < 400) {
    const location = new URL(response.headers().location, response.url());
    expect(location.pathname).toBe("/admin/login");
  } else {
    expect(body).toMatch(
      /<meta id="__next-page-redirect"[^>]*url=\/admin\/login"/,
    );
  }
  expect(body).not.toContain("<main");
  expect(body).not.toContain("<h1");

  await page.goto(path);
  await expect(page).toHaveURL("/admin/login");
}

test("an admin page is found", () => {
  expect(pages).not.toEqual([]);
});

for (const [index, { path }] of pages.entries()) {
  test.describe(path, () => {
    // An address for each page: the server limits attempts per IP.
    test.use({
      extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${index + 1}` },
    });

    test("redirects without a session", async ({ page }) => {
      await expectRedirect(page, path);
    });

    test("redirects with an edited session cookie", async ({ page }) => {
      const cookie = await editedSession(page);

      await expectRedirect(page, path, cookie);
    });
  });
}
