import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import packageJson from "../package.json";

// The libraries of the component tests (ADR 0015).

const adr = readFileSync(
  new URL(
    "../docs/adr/0015-end-to-end-accessibility-and-component-tests.md",
    import.meta.url,
  ),
  "utf8",
);

describe("the component test libraries", () => {
  it.each(["@testing-library/react", "@testing-library/dom", "jsdom"] as const)(
    "has %s at an exact version that ADR 0015 records",
    (name) => {
      const version = packageJson.devDependencies[name];

      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(adr).toContain(`\`${name}\` ${version}`);
    },
  );
});
