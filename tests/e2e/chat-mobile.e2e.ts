import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  addEvent,
  chatStates,
  controlAnswer,
  heldQuestion,
  holdChatState,
  onScreen,
  openChat,
  sentMessages,
  startEvent,
} from "../support/chat-states";
import { testTurnstileEnv } from "../support/turnstile-env";

// The look of `/` at the width of a phone (spec 10, requirement 5, the design in
// docs/design/chat). What a picture shows is compared by eye, in the pull
// request. These are the facts that can break unseen. An on-screen keyboard
// cannot be opened here: a low window stands for it.

const phone = { width: 390, height: 844 };

test.use({ viewport: phone });

const highlight = "rgb(255, 225, 77)";
/** Cloudflare's public test key that asks the visitor for an interaction. */
const challengeSiteKey = "3x00000000000000000000FF";
/** As a visitor writes one: it has places to break a line. */
const tooLongQuestion = "I bought a pair of trail shoes. ".repeat(17);
const citationName = "Source 1: refund-policy.pdf, page 2";
const lines = "A line of the answer.\n".repeat(40);

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const composer = (page: Page) => page.locator("[data-composer]");
const panel = (page: Page) => page.getByRole("dialog");
const excerptRegion = (page: Page) =>
  page.getByRole("region", { name: "Excerpt" });
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const styleOf = (locator: Locator, property: string) =>
  locator.evaluate(
    (element, property) => getComputedStyle(element).getPropertyValue(property),
    property,
  );

/** Of the page, or of an element that could scroll on its own. */
async function expectNoHorizontalScrolling(target: Page | Locator) {
  const root = "goto" in target ? target.locator("html") : target;
  const { scrollWidth, clientWidth } = await root.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));

  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

async function expectFullyInView(page: Page, control: Locator) {
  const box = await boxOf(control);

  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
}

/** Asks the suggested question, and gets this answer with its source. */
async function getAnswer(
  page: Page,
  content: string,
  source = { documentName: "refund-policy.pdf", excerpt: "Worn shoes." },
) {
  await controlAnswer(page, {
    kind: "stream",
    events: [
      startEvent,
      [
        "done",
        {
          outcome: "answered",
          content,
          sources: [{ citationNumber: 1, page: 2, ...source }],
        },
      ],
    ],
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  await expect(page.getByRole("button", { name: /^Source 1:/ })).not.toHaveCount(
    0,
  );
}

for (const state of chatStates) {
  test(`the state "${state}" fits, with the composer at the bottom`, async ({
    page,
  }) => {
    await holdChatState(page, state);

    await expectNoHorizontalScrolling(page);
    const box = await boxOf(composer(page));
    expect(box.y + box.height).toBe(phone.height);
    await expectFullyInView(page, input(page));
    await expectFullyInView(page, button(page, "Send"));
    if (["searching", "slow start", "streaming"].includes(state)) {
      await expectFullyInView(page, button(page, "Stop"));
    }
  });
}

test("the header, the questions and the composer have the sizes of a phone", async ({
  page,
}) => {
  await openChat(page);
  await expect(input(page)).toBeVisible();
  const header = page.getByRole("banner");

  expect((await boxOf(header)).height).toBeCloseTo(198, -1);
  expect(await styleOf(header.getByRole("heading"), "font-size")).toBe("20px");
  expect(await styleOf(header.locator("p").first(), "font-size")).toBe("18px");
  expect(await styleOf(header.locator("p").last(), "font-size")).toBe("14px");
  const question = page.getByRole("button", { name: heldQuestion });
  expect(await styleOf(question, "font-size")).toBe("20px");
  expect((await boxOf(question)).x).toBe(16);
  // The input is a row of one line, with the button under it.
  const field = await boxOf(input(page));
  const send = await boxOf(button(page, "Send"));
  expect(field.height).toBe(32);
  expect(field.width).toBeGreaterThan(330);
  expect(send.y).toBeGreaterThanOrEqual(field.y + field.height);
});

test("the suggested questions share the room equally", async ({ page }) => {
  await openChat(page);
  await expect(input(page)).toBeVisible();
  const rows = await page
    .getByRole("main")
    .getByRole("button", { name: /\?$/ })
    .all();
  expect(rows).toHaveLength(4);

  // Also the one whose question takes two lines.
  const { height } = await boxOf(rows[0]);
  for (const row of rows) {
    expect((await boxOf(row)).height).toBeCloseTo(height, 0);
  }
});

test("the input grows with a long question, up to a limit", async ({ page }) => {
  await openChat(page);

  await input(page).fill(tooLongQuestion);

  expect((await boxOf(input(page))).height).toBe(104);
  await expectFullyInView(page, button(page, "Send"));
  await expectNoHorizontalScrolling(page);
});

test("an answer and the support contact have the sizes of a phone", async ({
  page,
}) => {
  await holdChatState(page, "not found");
  const answer = onScreen(page, "I couldn't find this in the help documents.");

  expect(await styleOf(answer, "font-size")).toBe("16px");
  expect(
    await styleOf(page.getByRole("listitem").locator("p").first(), "font-size"),
  ).toBe("20px");
  const contact = onScreen(page, "You can ask our support team:");
  expect(await styleOf(contact, "font-size")).toBe("15px");
  await expect(
    page.getByRole("main").locator('[data-icon="mail"]'),
  ).toBeHidden();
});

test("the small suggestions after a limit keep clear of their lines", async ({
  page,
}) => {
  await holdChatState(page, "limit reached");
  const suggestion = page.getByRole("button", { name: heldQuestion });

  expect((await boxOf(suggestion)).height).toBe(44);

  await page.setViewportSize({ width: 320, height: 844 });

  // On two lines, with room above and under them.
  expect((await boxOf(suggestion)).height).toBeGreaterThan(55);
  expect(await styleOf(suggestion, "padding-top")).toBe("10px");
  expect(await styleOf(suggestion, "padding-bottom")).toBe("10px");
});

test("the source is a sheet at the bottom", async ({ page }) => {
  await holdChatState(page, "answered");

  await button(page, citationName).click();

  const box = await boxOf(panel(page));
  expect(box.x).toBe(0);
  expect(box.width).toBe(phone.width);
  expect(box.y).toBeCloseTo(244, -1);
  expect(box.y + box.height).toBeCloseTo(phone.height, 0);
  expect(await styleOf(panel(page), "border-top-left-radius")).toBe("12px");
  expect(await styleOf(panel(page), "border-bottom-left-radius")).toBe("0px");
  const title = panel(page).getByRole("heading");
  expect(await styleOf(title, "font-size")).toBe("20px");
  expect(await styleOf(title.locator("../.."), "background-color")).toBe(
    highlight,
  );
  expect(await styleOf(excerptRegion(page), "font-size")).toBe("16px");
  await expect(button(page, "Close")).toBeFocused();
  await expectNoHorizontalScrolling(page);
  await expectNoHorizontalScrolling(panel(page));
});

test("the sheet returns the focus to the citation that opened it", async ({
  page,
}) => {
  await getAnswer(page, "First [1]. Second [1].");
  const citations = button(page, citationName);
  await expect(citations).toHaveCount(2);
  const named = page.getByRole("dialog", { name: "refund-policy.pdf" });

  for (const citation of [citations.last(), citations.first()]) {
    await citation.click();
    await expect(named).toBeVisible();
    await expect(button(page, "Close")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(citation).toBeFocused();

    await citation.click();
    await button(page, "Close").click();
    await expect(page.locator("dialog")).toHaveCount(0);
    await expect(citation).toBeFocused();
  }
});

test("a long excerpt scrolls inside the sheet, and is only text", async ({
  page,
}) => {
  const markup = '<img src="x" alt="y">';
  await getAnswer(page, "Cited [1].", {
    documentName: `${markup}.pdf`,
    excerpt: `${markup}\n${"A line of the excerpt.\n".repeat(80)}`,
  });

  await page.getByRole("button", { name: /^Source 1:/ }).click();

  await expect(panel(page).getByRole("heading")).toHaveText(`${markup}.pdf`);
  await expect(excerptRegion(page)).toContainText(markup);
  await expect(panel(page).locator("img")).toHaveCount(0);
  const hidden = await excerptRegion(page).evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(hidden).toBeGreaterThan(0);
  const box = await boxOf(panel(page));
  expect(box.y + box.height).toBeCloseTo(phone.height, 0);
  await excerptRegion(page).focus();
  await page.keyboard.press("End");
  await expect
    .poll(() => excerptRegion(page).evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
});

test("a very long document name leaves room for the excerpt", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await getAnswer(page, "Cited [1].", {
    documentName: `${"a-very-long-name-".repeat(14)}.pdf`,
    excerpt: "A line of the excerpt.\n".repeat(20),
  });

  await page.getByRole("button", { name: /^Source 1:/ }).click();

  await expect(button(page, "Close")).toBeFocused();
  await expectFullyInView(page, button(page, "Close"));
  expect((await boxOf(panel(page))).height).toBe(256);
  expect((await boxOf(excerptRegion(page))).height).toBeGreaterThanOrEqual(128);
  await expectNoHorizontalScrolling(panel(page));
});

/** Makes the real widget ask, as in chat-page.e2e.ts, and waits for it. */
async function showChallenge(page: Page) {
  await page.route("/", async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll(
      testTurnstileEnv.TURNSTILE_SITE_KEY,
      challengeSiteKey,
    );
    await route.fulfill({ response, body });
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  const widget = page.getByTestId("bot-check");
  await expect
    .poll(async () => (await widget.boundingBox())?.height ?? 0, {
      timeout: 20_000,
    })
    .toBeGreaterThan(50);
  return widget;
}

test("the Turnstile widget fits", async ({ page }) => {
  const widget = await showChallenge(page);

  expect((await boxOf(widget)).width).toBeGreaterThanOrEqual(300);
  await expectFullyInView(page, widget);
  await expectNoHorizontalScrolling(widget);
  await expectNoHorizontalScrolling(page);
  await expectFullyInView(page, input(page));
});

/** Waits, as the height of the composer is measured after it changes. */
const expectScrollPaddingToClearComposer = (page: Page) =>
  expect
    .poll(async () => {
      const padding = await styleOf(
        page.locator("html"),
        "scroll-padding-bottom",
      );
      return parseFloat(padding) - (await boxOf(composer(page))).height;
    })
    .toBeGreaterThanOrEqual(0);

test("the page scrolls clear of the composer of a limit", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await holdChatState(page, "limit reached");
  // With the focus in the composer, there is nothing to scroll clear of.
  await page.getByRole("form").blur();

  await expectScrollPaddingToClearComposer(page);
});

for (const size of [
  phone,
  { width: 1024, height: 768 },
  { width: 1440, height: 700 },
]) {
  test(`the page scrolls clear of a challenge and a too-long question at ${size.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await showChallenge(page);
    await input(page).fill(tooLongQuestion);
    await input(page).blur();

    await expectScrollPaddingToClearComposer(page);
  });
}

test("asks the browser to make room for the on-screen keyboard", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    "content",
    /interactive-widget=resizes-content/,
  );
});

// At the top of the page, the composer does not go over the header. The lowest
// window has no room for both, so there the page is scrolled past the header.
for (const { pastHeader, ...size } of [
  { width: 390, height: 420, pastHeader: false },
  { width: 320, height: 320, pastHeader: true },
]) {
  test(`the input and its buttons stay in a window ${size.width} by ${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await controlAnswer(page, {
      kind: "stream",
      events: [startEvent],
      open: true,
    });
    await openChat(page);
    await page.getByRole("button", { name: heldQuestion }).click();
    await expect.poll(() => sentMessages(page)).toHaveLength(1);
    await addEvent(page, "delta", { text: lines });
    await expect(page.getByTestId("caret")).toBeAttached();
    await input(page).fill(tooLongQuestion);
    const header = await boxOf(page.getByRole("banner"));
    await page.evaluate(
      (top) => window.scrollTo(0, top),
      pastHeader ? header.height : 0,
    );

    await expectFullyInView(page, input(page));
    await expectFullyInView(page, button(page, "Stop"));
    await expectFullyInView(page, button(page, "Send"));
    await expectNoHorizontalScrolling(page);
  });

  test(`a citation is not under the composer at ${size.width} by ${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await getAnswer(page, `${lines}Cited [1].\n${lines}`);
    const citation = button(page, citationName);
    // Just behind the top of the composer.
    const { y } = await boxOf(composer(page));
    await citation.evaluate((element, y) => {
      window.scrollBy(0, element.getBoundingClientRect().top - y - 3);
    }, y);
    expect((await boxOf(citation)).y).toBeGreaterThan(y);
    await expect(input(page)).toBeFocused();

    await page.keyboard.press("Shift+Tab");

    await expect(citation).toBeFocused();
    const chip = await boxOf(citation);
    expect(chip.y).toBeGreaterThanOrEqual(0);
    expect(chip.y + chip.height).toBeLessThanOrEqual(
      (await boxOf(composer(page))).y,
    );
  });
}
