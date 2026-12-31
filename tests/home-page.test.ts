import { readFileSync } from "node:fs";
import { createElement } from "react";
import {
  renderToReadableStream,
  renderToStaticMarkup,
} from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import Home from "@/app/(public)/page";

// Playwright checks what a browser receives, in tests/e2e/home.e2e.ts.

// Pending until a test resolves it, as while `next build` prerenders the page.
const request = vi.hoisted(() => Promise.withResolvers<void>());

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: () => request.promise,
}));

vi.mock("@/features/chat", () => ({
  ChatPanel: ({ siteKey }: { siteKey: string }) => `panel with ${siteKey}`,
}));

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

describe("the chat panel of the home page", () => {
  afterEach(() => vi.unstubAllEnvs());

  // The order matters: the config is cached once it has been read.
  it("has a fallback, and reads the site key only for a request", async () => {
    // `next build` needs no key.
    vi.stubEnv("TURNSTILE_SITE_KEY", "");
    const errors: unknown[] = [];
    const stream = await renderToReadableStream(createElement(Home), {
      onError: (error) => void errors.push(error),
    });
    const [shell, whole] = stream.tee();
    const first = await shell.getReader().read();

    expect(new TextDecoder().decode(first.value)).toContain(
      "Loading the chat...",
    );
    expect(errors).toEqual([]);

    // Set after the start of the render, so an earlier read would have failed.
    vi.stubEnv("TURNSTILE_SITE_KEY", "key-of-this-run");
    request.resolve();

    expect(await new Response(whole).text()).toContain(
      "panel with key-of-this-run",
    );
    expect(errors).toEqual([]);
  });
});
