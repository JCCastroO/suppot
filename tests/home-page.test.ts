import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import Home from "@/app/(public)/page";

// Playwright checks what a browser receives, in tests/e2e/home.e2e.ts.

describe("the home page", () => {
  const markup = renderToStaticMarkup(createElement(Home));

  it("has one main and one h1", () => {
    expect(markup.match(/<main[ >]/g)).toHaveLength(1);
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1);
  });

  it("says what Suppot does", () => {
    expect(markup).toContain(
      "An AI support assistant that answers from help documents and cites its sources.",
    );
  });

  it("warns that it is a demo and asks for no personal information", () => {
    expect(markup).toContain(
      "This is a demo with fictional data. Please do not share personal information.",
    );
  });

  it.each(["src/app/(public)/page.tsx", "src/app/layout.tsx"])(
    "is not a Client Component: %s",
    (path) => {
      const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

      expect(source).not.toMatch(/^\s*["']use client["']/m);
    },
  );
});
