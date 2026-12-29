import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import Home from "@/app/(public)/page";
import config from "../vitest.config.mjs";

describe("Vitest configuration", () => {
  it("replaces server-only with an empty module", async () => {
    await expect(import("server-only")).resolves.toBeDefined();
  });

  it("splits the tests into a unit and an integration project", () => {
    expect(config.test?.projects).toMatchObject([
      {
        test: {
          name: "unit",
          exclude: expect.arrayContaining(["**/*.integration.test.ts"]),
        },
      },
      {
        test: {
          name: "integration",
          include: ["**/*.integration.test.ts"],
          globalSetup: ["./tests/support/global-setup.ts"],
        },
      },
    ]);
  });

  it("resolves the @/* alias", () => {
    expect(renderToStaticMarkup(createElement(Home))).toContain("<main");
  });
});
