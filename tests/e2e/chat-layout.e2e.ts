import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  addEvent,
  controlAnswer,
  heldQuestion,
  holdChatState,
  onScreen,
  openChat,
  sentMessages,
  startEvent,
} from "../support/chat-states";
import { resetDatabase } from "../support/e2e-database";

// The look of `/` at the width of a desktop (spec 10, the design in
// docs/design/chat). What a picture shows is compared by eye, in the pull
// request. These are the facts that can break unseen.

test.use({ viewport: { width: 1440, height: 900 } });

const ink = "rgb(26, 26, 23)";
const highlight = "rgb(255, 225, 77)";
const white = "rgb(255, 255, 255)";
/** As long as a question may be, and without a place to break a line. */
const longWord = "a".repeat(500);
const citationName = "Source 1: refund-policy.pdf, page 2";

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
const composer = (page: Page) => page.locator("[data-composer]");
const rail = (page: Page) => page.getByRole("banner");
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

const doneEvent = (
  content: string,
  source = { documentName: "refund-policy.pdf", excerpt: "Worn shoes." },
): [string, object] => [
  "done",
  {
    outcome: "answered",
    content,
    sources: [{ citationNumber: 1, page: 2, ...source }],
  },
];

test("a rail beside the conversation, and the composer at the bottom", async ({
  page,
}) => {
  await openChat(page);
  await expect(input(page)).toBeVisible();

  expect(await boxOf(rail(page))).toEqual({
    x: 0,
    y: 0,
    width: 400,
    height: 900,
  });
  expect(await styleOf(rail(page), "background-color")).toBe(highlight);
  const bottom = await boxOf(composer(page));
  expect(bottom.x).toBe(400);
  expect(bottom.y + bottom.height).toBe(900);
  // The suggested questions fill the room above it.
  const last = await boxOf(
    page.getByRole("button", { name: "How do I reset my password?" }),
  );
  expect(bottom.y - (last.y + last.height)).toBeLessThanOrEqual(1);
});

for (const state of ["empty", "searching", "streaming", "answered"] as const) {
  test(`the state "${state}" does not scroll sideways`, async ({ page }) => {
    await holdChatState(page, state);

    await expectNoHorizontalScrolling(page);
  });
}

test("a long word in a question does not scroll the page sideways", async ({
  page,
}) => {
  await resetDatabase();
  await openChat(page);

  await input(page).fill(longWord);
  await expectNoHorizontalScrolling(page);
  await page.keyboard.press("Enter");

  await expect(
    onScreen(page, "I couldn't find this in the help documents."),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("listitem")).toContainText(longWord);
  await expectNoHorizontalScrolling(page);
});

test("a long word in an answer or a source does not scroll sideways", async ({
  page,
}) => {
  await controlAnswer(page, {
    kind: "stream",
    events: [
      startEvent,
      doneEvent(`${longWord} [1]`, {
        documentName: `${longWord}.pdf`,
        excerpt: longWord,
      }),
    ],
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();

  const citation = page.getByRole("button", { name: /^Source 1:/ });
  await expect(citation).toBeVisible();
  await expectNoHorizontalScrolling(page);
  await citation.click();

  await expectNoHorizontalScrolling(page.getByRole("dialog"));
  await expectNoHorizontalScrolling(
    page.getByRole("region", { name: "Excerpt" }),
  );
});

test("the searching highlight sweeps, and is still with reduced motion", async ({
  page,
}) => {
  await holdChatState(page, "searching");
  const text = onScreen(page, "Searching the documents...").locator("span");

  expect(await styleOf(text, "animation-name")).toBe("sweep");
  expect(await styleOf(text, "animation-duration")).toBe("1.6s");
  expect(await styleOf(text, "animation-iteration-count")).toBe("infinite");

  await page.emulateMedia({ reducedMotion: "reduce" });

  expect(await styleOf(text, "animation-name")).toBe("none");
  expect(await styleOf(text, "background-size")).toBe("100% 100%");
});

test("a caret follows the text only while it streams, and a citation is a chip", async ({
  page,
}) => {
  await controlAnswer(page, {
    kind: "stream",
    events: [startEvent, ["delta", { text: "Worn shoes [1]." }]],
    open: true,
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  const caret = page.getByTestId("caret");
  const citation = page.getByRole("button", { name: citationName });

  await expect(caret).toBeVisible();
  expect(await styleOf(caret, "background-color")).toBe(highlight);
  await expect(citation).toHaveCount(0);

  await addEvent(page, ...doneEvent("Worn shoes [1]."));

  await expect(caret).toHaveCount(0);
  expect(await styleOf(citation, "background-color")).toBe(highlight);
  await citation.hover();
  expect(await styleOf(citation, "background-color")).toBe(ink);
  expect(await styleOf(citation, "color")).toBe(highlight);
});

test("the source panel is at the right edge, over the full height", async ({
  page,
}) => {
  await holdChatState(page, "answered");

  await page.getByRole("button", { name: citationName }).click();

  const panel = page.getByRole("dialog");
  expect(await boxOf(panel)).toEqual({
    x: 920,
    y: 0,
    width: 520,
    height: 900,
  });
  await expect(page.getByRole("button", { name: "Close" })).toBeFocused();
  await expectNoHorizontalScrolling(page);
});

test("a long conversation scrolls between the rail and the composer", async ({
  page,
}) => {
  await controlAnswer(page, {
    kind: "stream",
    events: [startEvent],
    open: true,
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  await expect.poll(() => sentMessages(page)).toHaveLength(1);
  const lines = "A line of the answer.\n".repeat(60);
  await addEvent(page, "delta", { text: `Start.\n${lines}` });
  await expect(page.getByTestId("caret")).toBeAttached();
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );

  // New text is followed, and stays above the composer.
  await addEvent(page, "delta", { text: lines });
  await expect
    .poll(async () => {
      const caret = await boxOf(page.getByTestId("caret"));
      return (await boxOf(composer(page))).y - (caret.y + caret.height);
    })
    .toBeGreaterThanOrEqual(0);

  expect((await boxOf(rail(page))).y).toBe(0);
  const bottom = await boxOf(composer(page));
  expect(bottom.y + bottom.height).toBe(900);
});

test("a citation that takes the focus is not under the composer", async ({
  page,
}) => {
  const lines = "A line of the answer.\n".repeat(40);
  await controlAnswer(page, {
    kind: "stream",
    events: [startEvent, doneEvent(`${lines}Cited [1].\n${lines}`)],
  });
  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  const citation = page.getByRole("button", { name: citationName });
  await expect(citation).toBeAttached();
  // Behind the composer, which is where the browser alone would leave it.
  await citation.evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    window.scrollBy(0, top - (window.innerHeight - 60));
  });
  const hidden = await boxOf(citation);
  expect(hidden.y).toBeGreaterThan((await boxOf(composer(page))).y);
  // Back from the input, by keyboard.
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(citation).toBeFocused();

  const chip = await boxOf(citation);
  expect(chip.y + chip.height).toBeLessThanOrEqual(
    (await boxOf(composer(page))).y,
  );
});

test("the page is light, also for a visitor who prefers dark", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openChat(page);
  const body = page.locator("body");

  expect(await styleOf(body, "background-color")).toBe(white);
  expect(await styleOf(body, "color")).toBe(ink);
  expect(await styleOf(page.locator("html"), "color-scheme")).toBe("light");
});

test("asks no outside host for anything but the bot check", async ({
  page,
  baseURL,
}) => {
  await resetDatabase();
  const hosts = new Set<string>();
  const fonts: string[] = [];
  page.context().on("request", (request) => {
    const url = new URL(request.url());
    if (!url.protocol.startsWith("http")) return;
    hosts.add(url.host);
    if (request.resourceType() === "font") fonts.push(url.host);
  });

  await openChat(page);
  await page.getByRole("button", { name: heldQuestion }).click();
  await expect(
    onScreen(page, "I couldn't find this in the help documents."),
  ).toBeVisible({ timeout: 20_000 });

  const own = new URL(baseURL!).host;
  expect([...hosts].sort()).toEqual(
    ["challenges.cloudflare.com", own].sort(),
  );
  expect(new Set(fonts)).toEqual(new Set([own]));
});

/** The colour of one point of an image, drawn by the browser at 32 px. */
const pixelOf = (page: Page, src: string, x: number, y: number) =>
  page.evaluate(
    async ([src, x, y]) => {
      const image = new Image();
      image.src = src as string;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0, 32, 32);
      const [r, g, b] = context.getImageData(x as number, y as number, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    },
    [src, x, y] as const,
  );

test("the favicon is the one of the design", async ({ page, request }) => {
  await page.goto("/");
  const icon = page.locator('link[rel="icon"][type="image/svg+xml"]');
  const served = await request.get((await icon.getAttribute("href"))!);

  expect(await served.text()).toBe(
    readFileSync(
      join(__dirname, "../../docs/design/chat/favicon.svg"),
      "utf8",
    ),
  );

  // For a browser that takes no SVG, or asks for this path on its own: the
  // marked point in the middle, on the dark square.
  expect(await pixelOf(page, "/favicon.ico", 16, 16)).toBe(highlight);
  expect(await pixelOf(page, "/favicon.ico", 16, 4)).toBe(ink);
});

/** Below this height, 30rem, the composer is not sticky. */
const stickyHeight = 480;

async function expectFullyInView(page: Page, control: Locator) {
  const box = await boxOf(control);

  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
}

for (const width of [320, 1440]) {
  test.describe(`a window ${width} wide and too low for the composer`, () => {
    test.use({ viewport: { width, height: 256 } });

    test("shows each suggested question that takes the focus", async ({
      page,
    }) => {
      await openChat(page);
      await expect(input(page)).toBeVisible();
      const questions = page.getByRole("main").getByRole("button", {
        name: /\?$/,
      });
      await expect(questions).toHaveCount(4);

      for (const question of await questions.all()) {
        // The rail scrolls on its own here, and may take the focus first.
        for (let presses = 0; presses < 3; presses += 1) {
          await page.keyboard.press("Tab");
          if (await question.evaluate((q) => q === document.activeElement)) {
            break;
          }
        }
        await expect(question).toBeFocused();
        await expectFullyInView(page, question);
      }
    });

    test("shows a citation that takes the focus", async ({ page }) => {
      const lines = "A line of the answer.\n".repeat(40);
      await controlAnswer(page, {
        kind: "stream",
        events: [startEvent, doneEvent(`${lines}Cited [1].\n${lines}`)],
      });
      await openChat(page);
      await page.getByRole("button", { name: heldQuestion }).click();
      const citation = page.getByRole("button", { name: citationName });
      await expect(citation).toBeAttached();
      await input(page).focus();

      await page.keyboard.press("Shift+Tab");

      await expect(citation).toBeFocused();
      await expectFullyInView(page, citation);
    });
  });
}

test("the composer is sticky only in a window that is tall enough", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: stickyHeight - 1 });
  await openChat(page);
  await expect(input(page)).toBeVisible();

  expect(await styleOf(composer(page), "position")).toBe("static");

  await page.setViewportSize({ width: 1440, height: stickyHeight });

  expect(await styleOf(composer(page), "position")).toBe("sticky");
});

// The composer is at its tallest here: narrow, and with a too-long question.
for (const height of [stickyHeight, 568]) {
  test.describe(`a window 320 wide and ${height} high`, () => {
    test.use({ viewport: { width: 320, height } });

    test("shows what takes the focus above the composer", async ({ page }) => {
      const lines = "A line of the answer.\n".repeat(40);
      await controlAnswer(page, {
        kind: "stream",
        events: [startEvent, doneEvent(`${lines}Cited [1].\n${lines}`)],
      });
      await openChat(page);
      await page.getByRole("button", { name: heldQuestion }).click();
      const citation = page.getByRole("button", { name: citationName });
      await expect(citation).toBeAttached();
      await input(page).fill("a".repeat(501));
      // Just behind the top of the composer.
      const { y } = await boxOf(composer(page));
      await citation.evaluate((element, y) => {
        window.scrollBy(0, element.getBoundingClientRect().top - y - 3);
      }, y);
      expect((await boxOf(citation)).y).toBeGreaterThan(y);

      await page.keyboard.press("Shift+Tab");

      await expect(citation).toBeFocused();
      await expectFullyInView(page, citation);
      const chip = await boxOf(citation);
      expect(chip.y + chip.height).toBeLessThanOrEqual(
        (await boxOf(composer(page))).y,
      );
    });

    test("shows each suggested question that takes the focus", async ({
      page,
    }) => {
      await openChat(page);
      await expect(input(page)).toBeVisible();

      for (const question of await page
        .getByRole("main")
        .getByRole("button", { name: /\?$/ })
        .all()) {
        await page.keyboard.press("Tab");

        await expect(question).toBeFocused();
        await expectFullyInView(page, question);
        const box = await boxOf(question);
        expect(box.y + box.height).toBeLessThanOrEqual(
          (await boxOf(composer(page))).y,
        );
      }
    });
  });
}
