import { expect, type Page, test } from "@playwright/test";

import { follow, link, main, signIn } from "../support/admin-page";
import { resetDatabase } from "../support/e2e-database";
import { uploadManual } from "../support/upload-manual";

// The security headers of the built server, and that its policy blocks nothing
// the app does (spec 13). The bot check is Cloudflare's real script and widget,
// with its public test key, which shows no challenge.

const turnstile = "https://challenges.cloudflare.com";

const responses = [
  { name: "the home page", path: "/", status: 200 },
  { name: "the login page", path: "/admin/login", status: 200 },
  { name: "an admin page", path: "/admin/documents", status: 200 },
  { name: "the health check", path: "/api/health", status: 200 },
  { name: "a missing page", path: "/not-a-page", status: 404 },
];

for (const { name, path, status } of responses) {
  test(`${name} sends the security headers`, async ({ request }) => {
    const response = await request.get(path);
    const headers = response.headers();

    expect(response.status()).toBe(status);
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["x-frame-options"]).toBe("DENY");

    const policy = headers["content-security-policy"].split("; ");
    expect(policy).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        `script-src 'self' 'unsafe-inline' ${turnstile}`,
        `frame-src ${turnstile}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ]),
    );
    expect(headers["content-security-policy"]).not.toMatch(
      /unsafe-eval|nonce-/,
    );
  });
}

/**
 * Collects what the policy blocks in the page, from before its first script
 * and on every page it loads. Frames of other sites, such as the widget, have
 * policies of their own and are left out.
 */
async function collectViolations(page: Page): Promise<string[]> {
  const violations: string[] = [];
  await page.exposeFunction("reportViolation", (violation: string) => {
    violations.push(violation);
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;

    document.addEventListener("securitypolicyviolation", (event) => {
      const { reportViolation } = window as unknown as {
        reportViolation: (violation: string) => void;
      };
      reportViolation(
        `${event.violatedDirective} blocked ${event.blockedURI} on ${location.pathname}`,
      );
    });
  });
  // Also what the browser only writes to the console.
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) {
      violations.push(message.text());
    }
  });

  return violations;
}

// Otherwise an empty list would prove nothing.
test("a blocked load is collected, also after a navigation", async ({
  page,
}) => {
  const violations = await collectViolations(page);
  await page.goto("/admin/login");
  await page.goto("/");

  await page.evaluate(() => {
    const image = document.createElement("img");
    image.src = "https://blocked.example/image.png";
    document.body.append(image);
  });

  await expect
    .poll(() => violations)
    .toContain("img-src blocked https://blocked.example/image.png on /");
});

test("the admin pages and a first question are not blocked", async ({
  page,
  baseURL,
}) => {
  await resetDatabase();
  const violations = await collectViolations(page);
  const frames: string[] = [];
  page.on("framenavigated", (frame) => frames.push(frame.url()));

  // Signs in with the form. The upload itself is sent past the page.
  await uploadManual(page, baseURL!);

  // The first question of a conversation takes a token of the widget.
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Your question" })
    .fill("Do secret refunds for returned shoes take five days?");
  await page.keyboard.press("Enter");
  const citation = page.getByRole("button", {
    name: "Source 1: manual.pdf, page 2",
  });
  await expect(citation).toBeVisible({ timeout: 20_000 });
  await citation.click();
  await expect(page.getByRole("dialog", { name: "manual.pdf" })).toBeVisible();
  // The script ran, and its frame was let in.
  expect(frames.some((url) => url.startsWith(`${turnstile}/`))).toBe(true);

  await signIn(page);
  // The page itself sends this upload.
  await page.getByLabel("PDF file").setInputFiles({
    name: "notes.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("not a PDF"),
  });
  const uploaded = page.waitForResponse("**/api/documents");
  await page.getByRole("button", { name: "Upload" }).click();
  await uploaded;
  await page.getByRole("button", { name: "Delete manual.pdf" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  // Without a page load, as a visitor of these pages moves.
  await follow(page, link(page, "Conversations"));
  const conversation = main(page)
    .getByRole("list", { name: "Conversations" })
    .getByRole("link");
  await conversation.click();
  await expect(page).toHaveURL(/\/admin\/conversations\/[0-9a-f-]+$/);
  await page.goto("/admin/unanswered-questions");
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();

  await page.goto("/admin/documents");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL("/admin/login");

  expect(violations).toEqual([]);
});
