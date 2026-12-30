import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import { fakeAdminPassword } from "../support/admin-env";
import { buildPdf } from "../support/build-pdf";
import { insertDocument, resetDatabase } from "../support/e2e-database";

// The upload on /admin/documents against the built server (spec 07). The AI
// provider is the fake one of playwright.config.ts.

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.10" } });

const main = (page: Page) => page.getByRole("main");
const field = (page: Page) => main(page).getByLabel("PDF file");
const uploadButton = (page: Page) =>
  main(page).getByRole("button", { name: "Upload" });
const alert = (page: Page) => main(page).getByRole("alert");
const documents = (page: Page) => main(page).getByRole("listitem");

const pdfFile = (name: string, bytes: Uint8Array | string) => ({
  name,
  mimeType: "application/pdf",
  buffer: Buffer.from(bytes),
});

const manual = () =>
  pdfFile("manual.pdf", buildPdf([["Refunds take five days."]]));

async function signIn(page: Page) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");
  await expect(field(page)).toBeVisible();
}

async function upload(page: Page, file: ReturnType<typeof pdfFile>) {
  await field(page).setInputFiles(file);
  await uploadButton(page).click();
}

test.beforeEach(async () => {
  await resetDatabase();
});

const rejected = [
  {
    case: "a renamed .txt file",
    file: () => pdfFile("notes.pdf", "These are notes."),
    message: "This file isn't a PDF. Choose a PDF file.",
  },
  {
    case: "a PDF of 201 pages",
    file: () =>
      pdfFile("long.pdf", buildPdf(Array.from({ length: 201 }, () => ["text"]))),
    message: "The PDF has more than 200 pages. Try splitting it.",
  },
  {
    case: "a password-protected PDF",
    file: () =>
      pdfFile(
        "locked.pdf",
        readFileSync(join(__dirname, "../support/pdf/password-protected.pdf")),
      ),
    message:
      "This PDF is password-protected. Remove the password and upload it again.",
  },
  {
    case: "a PDF with no text",
    file: () => pdfFile("scan.pdf", buildPdf([[]])),
    message: "We couldn't read any text. The file may be a scan.",
  },
];

for (const { case: name, file, message } of rejected) {
  test(`shows the message for ${name}`, async ({ page }) => {
    await signIn(page);

    await upload(page, file());

    await expect(alert(page)).toHaveText(message);
    await expect(uploadButton(page)).toBeEnabled();
    await expectNoSeriousViolations(page);
  });
}

test("shows the message for a file above 10 MB and sends nothing", async ({
  page,
}) => {
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(request.url());
  });
  await signIn(page);
  posts.length = 0;

  await upload(
    page,
    pdfFile("large.pdf", Buffer.alloc(10 * 1024 * 1024 + 1, "a")),
  );

  await expect(alert(page)).toHaveText(
    "This file is too large. The limit is 10 MB. Try splitting it.",
  );
  expect(posts).toEqual([]);
});

test("refuses an upload while another document is processing", async ({
  page,
}) => {
  await insertDocument({ name: "other.pdf", status: "processing" });
  await signIn(page);
  await expect(documents(page)).toContainText("Processing");

  await upload(page, manual());

  await expect(alert(page)).toHaveText(
    "Another document is being processed. Try again in a moment.",
  );
  await expect(documents(page)).toHaveCount(1);
});

test("uploads a PDF until it is ready, with the keyboard only", async ({
  page,
}) => {
  await signIn(page);
  await expect(page.getByText("No documents yet.")).toBeVisible();
  // Gone after a reload.
  await page.evaluate(() => Object.assign(window, { notReloaded: true }));

  // Not from the start of the page: after a sign-in, the focus may be anywhere.
  await page.getByRole("button", { name: "Log out" }).focus();
  // Before the steps that precede Enter. Playwright asks the browser to report
  // file choosers only when something waits for one, and does not wait for that
  // to take effect: a key sent right after can open the chooser unreported.
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Tab");
  // Answered by the page after it has received the request above.
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await (await chooser).setFiles(manual());
  await page.keyboard.press("Tab");
  await expect(uploadButton(page)).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(main(page).getByRole("status")).toHaveText(
    "manual.pdf is ready.",
  );
  await expect(documents(page)).toContainText(["manual.pdf"]);
  await expect(documents(page)).toContainText("Ready");
  await expect(field(page)).toHaveValue("");
  await expect(uploadButton(page)).toBeEnabled();
  expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
  await expectNoSeriousViolations(page);
});

test("shows Uploading while the request runs", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/documents", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.fallback();
  });
  await signIn(page);

  await upload(page, manual());

  await expect(main(page).getByRole("status")).toHaveText("Uploading…");
  await expect(uploadButton(page)).toBeDisabled();
  release();
  await expect(documents(page)).toContainText("Ready");
});

test("shows the connection error and the real status after a lost answer", async ({
  page,
}) => {
  // The server imports the file, and the browser never gets its answer.
  await page.route("**/api/documents", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await signIn(page);

  await upload(page, manual());

  await expect(alert(page)).toHaveText(
    "We couldn't reach the server. Check your connection and try again.",
  );
  await expect(documents(page)).toContainText("Ready");
});

test("offers to sign in again when the session ended", async ({ page }) => {
  await signIn(page);
  await page.context().clearCookies();

  await upload(page, manual());

  await expect(alert(page)).toHaveText("Your session ended. Sign in again.");
  await expectNoSeriousViolations(page);
  await expect(page).toHaveURL("/admin/documents");
  await alert(page).getByRole("link", { name: "Sign in again." }).click();
  await expect(page).toHaveURL("/admin/login");
});
