import { expect, type Locator, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import { fakeAdminPassword } from "../support/admin-env";
import {
  insertConversation,
  type NewExchange,
  resetDatabase,
} from "../support/e2e-database";
import { dummyTurnstileToken } from "../support/turnstile-env";
import { refunds, uploadManual } from "../support/upload-manual";

// /admin/conversations and the detail of one against the built server (spec 12).

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.40" } });

const listPath = "/admin/conversations";
const visitorId = "5f0c0a52-7d0e-4a43-9d7e-2b6a1c9e4f11";
const unknownId = "00000000-0000-4000-8000-000000000000";
const emptyText =
  "No conversations yet. They appear here after customers ask questions.";

const main = (page: Page) => page.getByRole("main");
const heading = (page: Page, name: string) =>
  main(page).getByRole("heading", { level: 1, name });
const rows = (page: Page) =>
  main(page)
    .getByRole("list", { name: "Conversations" })
    .getByRole("listitem");
const link = (page: Page, name: string) =>
  page.getByRole("link", { name, exact: true });

async function signIn(page: Page) {
  await page.goto("/admin/login");
  await page
    .getByLabel("Password")
    .filter({ visible: true })
    .fill(fakeAdminPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/admin/documents");
}

const seed = (createdAt: string, ...exchanges: NewExchange[]) =>
  insertConversation({
    visitorId,
    createdAt: new Date(createdAt),
    exchanges,
  });

/** Tabs until the link has the focus, and follows it. */
async function follow(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 60; presses++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((node) => node === document.activeElement)) {
      return page.keyboard.press("Enter");
    }
  }
  throw new Error("The keyboard did not reach the link");
}

async function expectNoViolations(page: Page) {
  const { violations } = await expectNoSeriousViolations(page);
  expect(violations).toEqual([]);
}

test.beforeEach(async () => {
  await resetDatabase();
});

test("the documents and the empty list link to each other", async ({
  page,
}) => {
  await signIn(page);

  await follow(page, link(page, "Conversations"));
  await expect(page).toHaveURL(listPath);
  await expect(heading(page, "Conversations")).toBeVisible();
  await expect(main(page).getByText(emptyText)).toBeVisible();
  await expectNoViolations(page);

  await follow(page, link(page, "Documents"));
  await expect(page).toHaveURL("/admin/documents");
  await expect(heading(page, "Documents")).toBeVisible();
});

test("pages the list, without the visitor id in the HTML", async ({ page }) => {
  // 26: one more than a page. The oldest has no answer.
  for (let minute = 1; minute <= 26; minute++) {
    await seed(`2027-01-02T10:${String(minute).padStart(2, "0")}:00Z`, {
      question: `Question number ${minute}? ${"Long text. ".repeat(40)}`,
      reply: {
        outcome: minute === 1 ? "not_found" : "answered",
        content: "An answer.",
      },
    });
  }
  await signIn(page);
  await page.goto(listPath);

  await expect(rows(page)).toHaveCount(25);
  await expect(rows(page).first()).toContainText("Question number 26?");
  await expect(rows(page).first()).toContainText("1 question");
  await expect(rows(page).first().locator("time")).toHaveText(
    /^Jan 2, 2027, 10:26\sAM UTC$/,
  );
  await expect(main(page).getByText("Has an unanswered question")).toHaveCount(
    0,
  );
  await expect(link(page, "Newest")).toHaveCount(0);
  // Shortened with CSS: the text is cut, and the page does not get wider.
  const first = rows(page).first().getByRole("link");
  expect(
    await first.evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  await expectNoViolations(page);
  const html = await (await page.request.get(listPath)).text();
  expect(html).toContain("Question number 26?");
  expect(html).not.toContain(visitorId);

  await follow(page, link(page, "Next"));
  await expect(page).toHaveURL(/\/admin\/conversations\?cursor=\d+_[0-9a-f-]+$/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Question number 1?");
  await expect(rows(page)).toContainText("Has an unanswered question");
  await expect(link(page, "Next")).toHaveCount(0);

  await follow(page, link(page, "Newest"));
  await expect(page).toHaveURL(listPath);
  await expect(rows(page)).toHaveCount(25);
});

test("an empty page with a cursor does not say that there is none", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`${listPath}?cursor=1_${unknownId}`);

  await expect(
    main(page).getByText("There are no older conversations."),
  ).toBeVisible();
  await expect(main(page).getByText(emptyText)).toHaveCount(0);
  await expect(link(page, "Newest")).toBeVisible();
});

test("shows the detail of a conversation", async ({ page }) => {
  const markup = '<img src="x"> **bold** [a](/b)';
  const id = await seed(
    "2027-01-02T09:00:00Z",
    {
      question: `First ${markup}`,
      reply: {
        outcome: "answered",
        content: `Answer ${markup}`,
        sources: [
          {
            documentName: `Name ${markup}`,
            page: 7,
            excerpt: `Excerpt ${markup}`,
            score: 0.5,
          },
        ],
      },
    },
    { question: "Second?" },
    { question: "Third?", reply: { outcome: "error", content: "" } },
  );
  await signIn(page);
  await page.goto(listPath);
  await expect(rows(page)).toContainText("3 questions");

  await follow(page, link(page, `First ${markup}`));
  await expect(page).toHaveURL(`${listPath}/${id}`);
  await expect(heading(page, "Conversation")).toBeVisible();
  const exchanges = main(page)
    .getByRole("list", { name: "Questions and replies" })
    .locator(":scope > li");
  await expect(exchanges).toHaveCount(3);
  await expect(exchanges.nth(0)).toContainText("Outcome: Answered");
  await expect(exchanges.nth(0)).toContainText(`Answer ${markup}`);
  await expect(exchanges.nth(0)).toContainText(`[1] Name ${markup}`);
  await expect(exchanges.nth(0)).toContainText("Page 7");
  await expect(exchanges.nth(0)).toContainText("Similarity score 0.500");
  await expect(exchanges.nth(0)).toContainText(`Excerpt ${markup}`);
  await expect(exchanges.nth(0)).toContainText("Document deleted");
  await expect(exchanges.nth(1)).toContainText("No reply");
  await expect(exchanges.nth(2)).toContainText("Outcome: Error");
  await expect(main(page).locator("img")).toHaveCount(0);
  await expect(main(page).locator("time").first()).toHaveAttribute(
    "datetime",
    "2027-01-02T09:00:00.000Z",
  );
  await expectNoViolations(page);
  const html = await (await page.request.get(`${listPath}/${id}`)).text();
  expect(html).toContain("Second?");
  expect(html).not.toContain(visitorId);

  await follow(page, link(page, "Conversations"));
  await expect(page).toHaveURL(listPath);
  await page.goto(`${listPath}/${id}`);
  await follow(page, link(page, "Documents"));
  await expect(page).toHaveURL("/admin/documents");
});

for (const id of [unknownId, "not-an-id"]) {
  test(`shows a not-found page for the id ${id}`, async ({ page }) => {
    await signIn(page);
    await page.goto(`${listPath}/${id}`);

    await expect(heading(page, "Conversation not found")).toBeVisible();
    await expect(
      main(page).getByText("There is no conversation at this address."),
    ).toBeVisible();
    await expectNoViolations(page);

    await follow(page, link(page, "Conversations"));
    await expect(page).toHaveURL(listPath);
  });

  test(`redirects when signed out, for the id ${id}`, async ({ page }) => {
    const response = await page.request.get(`${listPath}/${id}`);
    const body = await response.text();
    expect(body).not.toContain("<main");
    expect(body).not.toContain("Conversation not found");

    await page.goto(`${listPath}/${id}`);

    await expect(page).toHaveURL("/admin/login");
  });
}

test("a question sent through the chat appears after a reload", async ({
  page,
  context,
}) => {
  const question = "How long does delivery take to Lisbon?";
  await signIn(page);
  await page.goto(listPath);
  await expect(main(page).getByText(emptyText)).toBeVisible();

  const chat = await context.newPage();
  await chat.goto("/");
  await expect(
    chat.locator('script[src^="https://challenges.cloudflare.com/"]'),
  ).toBeAttached();
  const answered = chat.waitForResponse("**/api/messages");
  await chat.getByRole("textbox", { name: "Your question" }).fill(question);
  await chat.keyboard.press("Enter");
  // The stream ends after the reply is saved.
  await (await answered).finished();

  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByRole("link")).toHaveText(question);
  // There are no documents.
  await expect(rows(page)).toContainText("Has an unanswered question");
});

test("keeps the excerpt of a deleted document", async ({
  page,
  baseURL,
  browser,
}) => {
  await uploadManual(page, baseURL!);
  const visitor = await browser.newContext();
  try {
    const response = await visitor.request.post("/api/messages", {
      data: {
        question: "Do secret refunds for returned shoes take five days?",
        turnstileToken: dummyTurnstileToken,
      },
    });
    expect(await response.text()).toContain('"outcome":"answered"');
  } finally {
    await visitor.close();
  }

  await page.goto(listPath);
  await rows(page).getByRole("link").click();
  const sources = main(page).getByRole("list", { name: "Sources" });
  await expect(sources).toContainText(refunds);
  await expect(sources).toContainText("[1] manual.pdf");
  await expect(sources).not.toContainText("Document deleted");

  const { documents } = await (
    await page.request.get("/api/documents")
  ).json();
  const deleted = await page.request.delete(
    `/api/documents/${documents[0].id}`,
    { headers: { origin: new URL(baseURL!).origin } },
  );
  expect(deleted.ok()).toBe(true);
  await page.reload();

  await expect(sources).toContainText(refunds);
  await expect(sources).toContainText("Document deleted");
});
