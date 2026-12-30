import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

const failingImpacts = ["serious", "critical"];

/** Fails when axe finds a serious or critical violation on the page. */
export async function expectNoSeriousViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();

  // One line per violation, so that the failure names the rule and the nodes.
  const found = violations
    .filter(({ impact }) => failingImpacts.includes(impact ?? ""))
    .map(({ id, impact, nodes }) => {
      const targets = nodes.map(({ target }) => target.join(" ")).join(", ");
      return `${id} (${impact}): ${targets}`;
    });

  expect(found).toEqual([]);
}
