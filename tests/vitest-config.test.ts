import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import Home from "@/app/(public)/page";

describe("Vitest configuration", () => {
  it("replaces server-only with an empty module", async () => {
    await expect(import("server-only")).resolves.toBeDefined();
  });

  it("resolves the @/* alias", () => {
    expect(renderToStaticMarkup(createElement(Home))).toContain("<main");
  });
});
