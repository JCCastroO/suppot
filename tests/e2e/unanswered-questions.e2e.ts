import { expect, type Page, test } from "@playwright/test";

import {
  expectNoViolations,
  follow,
  link,
  main,
  signIn,
} from "../support/admin-page";
import { askWithoutDocuments } from "../support/ask-in-chat";
import {
  insertConversation,
  type NewExchange,
  resetDatabase,
  visitorIdentifiers,
} from "../support/e2e-database";

// /admin/unanswered-questions against the built server (spec 12).
// admin-protection.e2e.ts finds the page and checks that it redirects when
// signed out and with an edited session cookie.

test.use({ extraHTTPHeaders: { "x-forwarded-for": "192.0.2.41" } });

const listPath = "/admin/unanswered-questions";
const visitorId = "5f0c0a52-7d0e-4a43-9d7e-2b6a1c9e4f11";
const emptyText =
  "No unanswered questions. Questions that the documents could not answer will appear here.";

const heading = (page: Page, name: string) =>
  main(page).getByRole("heading", { level: 1, name });
const rows = (page: Page) =>
  main(page)
    .getByRole("list", { name: "Unanswered questions" })
    .getByRole("listitem");

const seed = (createdAt: string, ...exchanges: NewExchange[]) =>
  insertConversation({
    visitorId,
    createdAt: new Date(createdAt),
    exchanges,
  });

const notFound = (question: string): NewExchange => ({
  question,
  reply: { outcome: "not_found", content: "A reply that stays unseen." },
});

test.beforeEach(async () => {
  await resetDatabase();
});

test("links the admin pages to each other, also while empty", async ({
  page,
}) => {
  await signIn(page);

  await follow(page, link(page, "Unanswered questions"));
  await expect(page).toHaveURL(listPath);
  await expect(heading(page, "Unanswered questions")).toBeVisible();
  await expect(main(page).getByText(emptyText)).toBeVisible();
  await expect(link(page, "Unanswered questions")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expectNoViolations(page);

  await follow(page, link(page, "Conversations"));
  await expect(heading(page, "Conversations")).toBeVisible();
  await follow(page, link(page, "Unanswered questions"));
  await expect(page).toHaveURL(listPath);
  await follow(page, link(page, "Documents"));
  await expect(heading(page, "Documents")).toBeVisible();
});

test("lists only the questions without an answer in the documents", async ({
  page,
}) => {
  const markup = '<img src="x"> **bold** [a](/b)';
  const id = await seed(
    "2027-01-02T09:00:00Z",
    notFound(`First ${markup}`),
    {
      question: "Answered?",
      reply: { outcome: "answered", content: "An answer." },
    },
    { question: "Failed?", reply: { outcome: "error", content: "" } },
    { question: "Waiting?" },
    notFound("Second?"),
  );
  await signIn(page);
  await page.goto(listPath);

  // Newest first.
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).getByRole("link")).toHaveText([
    "Second?",
    `First ${markup}`,
  ]);
  await expect(rows(page).locator("time")).toHaveText([
    /^Jan 2, 2027, 9:00\sAM UTC$/,
    /^Jan 2, 2027, 9:00\sAM UTC$/,
  ]);
  await expect(main(page).locator("img")).toHaveCount(0);
  await expectNoViolations(page);

  const html = await (await page.request.get(listPath)).text();
  expect(html).toContain("Second?");
  expect(html).not.toContain("A reply that stays unseen.");
  expect(html).not.toContain(visitorId);

  await follow(page, link(page, "Second?"));
  await expect(page).toHaveURL(`/admin/conversations/${id}`);
});

test("pages the list", async ({ page }) => {
  // 26: one more than a page.
  for (let minute = 1; minute <= 26; minute++) {
    await seed(
      `2027-01-02T10:${String(minute).padStart(2, "0")}:00Z`,
      notFound(`Question number ${minute}?`),
    );
  }
  await signIn(page);
  await page.goto(listPath);

  await expect(rows(page)).toHaveCount(25);
  await expect(rows(page).first()).toContainText("Question number 26?");
  await expect(link(page, "Newest")).toHaveCount(0);

  await follow(page, link(page, "Next"));
  await expect(page).toHaveURL(
    /\/admin\/unanswered-questions\?cursor=\d+_[0-9a-f-]+$/,
  );
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Question number 1?");
  await expect(link(page, "Next")).toHaveCount(0);

  await follow(page, link(page, "Newest"));
  await expect(page).toHaveURL(listPath);
  await expect(rows(page)).toHaveCount(25);
});

test("an empty page with a cursor does not say that there is none", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`${listPath}?cursor=1_00000000-0000-4000-8000-000000000000`);

  await expect(
    main(page).getByText("There are no older unanswered questions."),
  ).toBeVisible();
  await expect(main(page).getByText(emptyText)).toHaveCount(0);
  await expect(link(page, "Newest")).toBeVisible();
});

test("a question asked through the chat appears, without its reply", async ({
  page,
  context,
}) => {
  const question = "How long does delivery take to Porto?";
  await signIn(page);
  await askWithoutDocuments(await context.newPage(), question);

  await page.goto(listPath);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).getByRole("link")).toHaveText(question);
  await expect(main(page)).not.toContainText("I couldn't find this");
  const html = await (await page.request.get(listPath)).text();
  expect(html).toContain(question);
  expect(html).not.toContain("find this");
  const identifiers = await visitorIdentifiers();
  // The visitor's id, and the hash that the limit of an address counts.
  expect(identifiers.length).toBeGreaterThanOrEqual(2);
  expect(identifiers).toContainEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
  for (const identifier of identifiers) {
    expect(html).not.toContain(identifier);
  }

  await follow(page, link(page, question));
  await expect(page).toHaveURL(/\/admin\/conversations\/[0-9a-f-]+$/);
  await expect(heading(page, "Conversation")).toBeVisible();
  await expect(main(page)).toContainText(question);
});
