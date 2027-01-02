import { expect, type Locator, type Page, test } from "@playwright/test";

import { expectNoSeriousViolations } from "../support/accessibility";
import {
  addEvent,
  chatStates,
  controlAnswer,
  heldQuestion,
  holdChatState,
  limitMessage,
  onScreen,
  openChat,
  sentMessages,
  startEvent,
} from "../support/chat-states";
import { contrastRatio } from "../support/contrast";

// Contrast and motion of `/` at both widths of the design, in the states of
// spec 10 and with a source open ("Accessibility"). The answers are given by the
// browser.

const viewports = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
const screens = [...chatStates, "source open"] as const;
type Screen = (typeof screens)[number];

/** WCAG 1.4.3, for text of a normal size, and 1.4.11, for what is not text. */
const textContrast = 4.5;
const otherContrast = 3;

const citationName = "Source 1: refund-policy.pdf, page 2";
const input = (page: Page) =>
  page.getByRole("textbox", { name: "Your question" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function holdScreen(page: Page, screen: Screen) {
  if (screen !== "source open") return holdChatState(page, screen);

  await holdChatState(page, "answered");
  await button(page, citationName).click();
  await expect(button(page, "Close")).toBeFocused();
}

/**
 * The text on the highlight that sweeps. axe cannot tell what is behind a
 * gradient, so it leaves this contrast undecided.
 */
async function expectReadableOnSweep(page: Page, selector: string) {
  const { color, gradient, page: behind } = await page
    .locator(selector)
    .evaluate((element) => {
      const { color, backgroundImage } = getComputedStyle(element);
      return {
        color,
        gradient: backgroundImage.match(/rgb\([^)]*\)/g) ?? [],
        page: getComputedStyle(document.body).backgroundColor,
      };
    });

  // As far as the sweep has come, the text is on the highlight, and after it on
  // the page.
  expect(gradient.length).toBeGreaterThan(0);
  for (const background of [...gradient, behind]) {
    expect(contrastRatio(color, background)).toBeGreaterThanOrEqual(
      textContrast,
    );
  }
}

/** The colours of a control, and of what is around it. */
const coloursOf = (control: Locator) =>
  control.evaluate((element) => {
    const backgroundOf = (from: Element | null): string => {
      for (let node = from; node; node = node.parentElement) {
        const colour = getComputedStyle(node).backgroundColor;
        if (colour !== "rgba(0, 0, 0, 0)") return colour;
      }
      return "rgb(255, 255, 255)";
    };
    const style = getComputedStyle(element);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outline: style.outlineColor,
      borderWidth: style.borderBottomWidth,
      border: style.borderBottomColor,
      inside: backgroundOf(element),
      around: backgroundOf(element.parentElement),
    };
  });

/** By keyboard, as only that focus has to show. */
async function expectFocusContrast(page: Page, control: Locator) {
  for (let presses = 0; presses < 20; presses += 1) {
    await page.keyboard.press("Tab");
    if (await control.evaluate((node) => node === document.activeElement)) break;
  }
  await expect(control).toBeFocused();

  const colours = await coloursOf(control);
  expect(colours.outlineStyle).toBe("solid");
  expect(parseFloat(colours.outlineWidth)).toBeGreaterThanOrEqual(2);
  expect(
    contrastRatio(colours.outline, colours.around),
  ).toBeGreaterThanOrEqual(otherContrast);
}

/** The border against both of its sides. */
async function expectBorderContrast(control: Locator) {
  const colours = await coloursOf(control);

  expect(parseFloat(colours.borderWidth)).toBeGreaterThanOrEqual(1);
  for (const side of [colours.inside, colours.around]) {
    expect(contrastRatio(colours.border, side)).toBeGreaterThanOrEqual(
      otherContrast,
    );
  }
}

/** A button without a border is told apart by its fill. */
async function expectFillContrast(control: Locator) {
  const { inside, around } = await coloursOf(control);

  expect(contrastRatio(inside, around)).toBeGreaterThanOrEqual(otherContrast);
}

/** The border around the input and its buttons. */
const inputBox = (page: Page) => input(page).locator("..");

type Controls = {
  focus: Locator[];
  border?: Locator[];
  fill?: Locator[];
};

// Every kind of control, in a screen that has it. A disabled control is exempt
// (WCAG 1.4.11): Send without text, and after a limit the input and the
// suggestions. A citation has no border: its number says what it is.
const controls: [string, Screen, (page: Page) => Promise<Controls> | Controls][] =
  [
    [
      "the suggestions",
      "empty",
      async (page) => {
        const suggestions = await page
          .getByRole("main")
          .getByRole("button", { name: /\?$/ })
          .all();
        expect(suggestions).toHaveLength(4);
        // The last has no line: the composer's is under it.
        return { focus: suggestions, border: suggestions.slice(0, -1) };
      },
    ],
    [
      "the input and Send",
      "empty",
      async (page) => {
        await input(page).fill("Boots?");
        return {
          focus: [input(page), button(page, "Send")],
          border: [inputBox(page)],
          fill: [button(page, "Send")],
        };
      },
    ],
    [
      "Stop",
      "streaming",
      (page) => ({
        focus: [button(page, "Stop")],
        border: [button(page, "Stop")],
      }),
    ],
    [
      "a citation",
      "answered",
      (page) => ({ focus: [button(page, citationName)] }),
    ],
    [
      "the support link",
      "not found",
      (page) => ({ focus: [page.getByRole("main").getByRole("link")] }),
    ],
    [
      "Try again",
      "connection lost",
      (page) => ({
        focus: [button(page, "Try again")],
        border: [button(page, "Try again")],
      }),
    ],
    [
      "the source panel",
      "source open",
      (page) => ({
        focus: [
          page.getByRole("region", { name: "Excerpt" }),
          button(page, "Close"),
        ],
        border: [button(page, "Close")],
      }),
    ],
  ];

/** What moves on the page, or would when something changes. */
const motionOf = (page: Page) =>
  page.evaluate(() => ({
    // CSS animations and transitions that run, and those made by a script.
    running: document.getAnimations().length,
    styled: [...document.querySelectorAll("*")]
      .filter((element) => {
        const style = getComputedStyle(element);
        return (
          style.animationName !== "none" ||
          !/^0s(, 0s)*$/.test(style.transitionDuration) ||
          style.scrollBehavior !== "auto"
        );
      })
      .map((element) => element.outerHTML.slice(0, 100)),
  }));

const still = { running: 0, styled: [] };

for (const viewport of viewports) {
  test.describe(`at ${viewport.width} px`, () => {
    test.use({ viewport });

    test("the storage notice comes first, with no violation", async ({
      page,
    }) => {
      await holdScreen(page, "empty");
      const notice = page.getByText(
        "Your questions are sent to OpenAI to generate answers, stored for 90 days and can be read by our team. Please don't share personal information.",
      );

      await expect(notice).toBeVisible();
      const suggestion = await button(page, heldQuestion).elementHandle();
      // 4 is Node.DOCUMENT_POSITION_FOLLOWING.
      expect(
        await notice.evaluate(
          (element, other) => element.compareDocumentPosition(other!),
          suggestion,
        ),
      ).toBe(4);
      const { violations } = await expectNoSeriousViolations(page);
      expect(violations).toEqual([]);
    });

    for (const screen of screens) {
      test(`"${screen}" passes axe, with its contrast rules`, async ({
        page,
      }) => {
        await holdScreen(page, screen);

        const { passes, incomplete } = await expectNoSeriousViolations(page);

        // The rule ran, and what it left undecided is only the sweep.
        expect(passes.map(({ id }) => id)).toContain("color-contrast");
        const undecided = incomplete
          .filter(({ id }) => id.startsWith("color-contrast"))
          .flatMap(({ nodes }) => nodes);
        const sweeps = screen === "searching" || screen === "slow start";
        expect(undecided).toHaveLength(sweeps ? 1 : 0);
        for (const { target } of undecided) {
          await expectReadableOnSweep(page, target.join(" "));
        }
      });
    }

    for (const [name, screen, controlsOf] of controls) {
      test(`${name}: focus and borders have contrast`, async ({ page }) => {
        await holdScreen(page, screen);
        const { focus, border = [], fill = [] } = await controlsOf(page);

        // Before the focus: nothing here changes a border on focus.
        for (const control of border) await expectBorderContrast(control);
        for (const control of fill) await expectFillContrast(control);
        for (const control of focus) await expectFocusContrast(page, control);
      });
    }

    test("the border of a too-long question has contrast", async ({ page }) => {
      await openChat(page);

      await input(page).fill("a".repeat(501));

      await expect(input(page)).toHaveAttribute("aria-invalid", "true");
      await expectBorderContrast(inputBox(page));
    });

    test("the focus on the form after a limit has contrast", async ({
      page,
    }) => {
      await controlAnswer(page, {
        kind: "refusal",
        status: 429,
        code: "VISITOR_LIMIT",
        message: limitMessage,
      });
      await openChat(page);
      await input(page).focus();
      await page.keyboard.type("Boots?");
      await page.keyboard.press("Enter");
      const form = page.getByRole("form", { name: "Ask a question" });
      await expect(form).toBeFocused();

      const colours = await coloursOf(form);

      expect(colours.outlineStyle).toBe("solid");
      expect(
        contrastRatio(colours.outline, colours.around),
      ).toBeGreaterThanOrEqual(otherContrast);
    });

    for (const screen of screens) {
      test(`nothing moves in "${screen}" with reduced motion`, async ({
        page,
      }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });

        await holdScreen(page, screen);

        expect(await motionOf(page)).toEqual(still);
      });
    }

    // So that the check above is known to see the motion there is.
    for (const state of ["searching", "slow start"] as const) {
      test(`the highlight of "${state}" moves without reduced motion`, async ({
        page,
      }) => {
        await holdChatState(page, state);

        expect((await motionOf(page)).running).toBe(1);
      });
    }

    test("a source opens and closes without motion, if reduced", async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await holdChatState(page, "answered");

      for (const close of [
        () => page.keyboard.press("Escape"),
        () => button(page, "Close").click(),
      ]) {
        await button(page, citationName).click();
        await expect(button(page, "Close")).toBeFocused();
        expect(await motionOf(page)).toEqual(still);

        await close();
        await expect(page.locator("dialog")).toHaveCount(0);
        expect(await motionOf(page)).toEqual(still);
      }
    });

    test("new text is scrolled to at once, if reduced", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await controlAnswer(page, {
        kind: "stream",
        events: [startEvent],
        open: true,
      });
      await openChat(page);
      await button(page, heldQuestion).click();
      await expect.poll(() => sentMessages(page)).toHaveLength(1);
      const lines = "A line of the answer.\n".repeat(60);
      await addEvent(page, "delta", { text: lines });
      await expect(onScreen(page, "A line of the answer.")).toBeAttached();
      await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        // Keeps how the page asks for a scroll from now on.
        const behaviours: string[] = [];
        (window as unknown as { behaviours: string[] }).behaviours = behaviours;
        const scrollTo = window.scrollTo.bind(window);
        window.scrollTo = (...args: unknown[]) => {
          const [first] = args;
          behaviours.push(
            (typeof first === "object" &&
              (first as ScrollToOptions).behavior) ||
              "auto",
          );
          (scrollTo as (...args: unknown[]) => void)(...args);
        };
      });

      await addEvent(page, "delta", { text: lines });

      // `auto` is at once, as no element asks for a smooth scroll in CSS.
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as { behaviours: string[] }).behaviours,
          ),
        )
        .toEqual(["auto"]);
      expect(await motionOf(page)).toEqual(still);
    });
  });
}
