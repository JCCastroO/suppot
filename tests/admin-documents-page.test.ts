import { Children, isValidElement, type ReactElement, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DocumentsPage from "@/app/admin/documents/page";

import { fakeAdminEnv } from "./support/admin-env";

// The page checks the session inside <Suspense> (ADR 0017). Playwright checks
// what a browser receives.

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/cache", () => ({ io: async () => {} }));

type Props = { fallback: ReactElement<{ children: unknown }>; children: unknown };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the documents page", () => {
  const page = DocumentsPage() as ReactElement<Props>;

  it("is only a Suspense with a neutral loading text", () => {
    expect(page.type).toBe(Suspense);
    expect(page.props.fallback.type).toBe("p");
    expect(page.props.fallback.props.children).toBe("Loading…");
  });

  it("redirects from inside it, before anything is rendered", async () => {
    vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
    const [child] = Children.toArray(page.props.children as ReactElement);
    if (!isValidElement(child) || typeof child.type !== "function") {
      throw new Error("Expected a component");
    }
    const Documents = child.type as () => Promise<unknown>;

    await expect(Documents()).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/admin/login;"),
    });
  });
});
