import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import nextConfig from "../next.config";

// The headers of next.config.ts (spec 13). The end-to-end tests check them on
// the built server, and in a browser.

const turnstile = "https://challenges.cloudflare.com";

/** The directives of the policy of every path, as `next` would read them. */
async function policyFor(nodeEnv: string) {
  vi.stubEnv("NODE_ENV", nodeEnv);
  const rules = await nextConfig.headers!();
  const everyPath = rules.find(({ source }) => source === "/:path*")!;
  const policy = everyPath.headers.find(
    ({ key }) => key === "Content-Security-Policy",
  )!.value;

  return Object.fromEntries(
    policy.split("; ").map((directive) => {
      const [name, ...sources] = directive.split(" ");
      return [name, sources];
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the security headers", () => {
  it("has the policy of production, without eval or a nonce", async () => {
    expect(await policyFor("production")).toEqual({
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-inline'", turnstile],
      "style-src": ["'self'", "'unsafe-inline'"],
      "frame-src": [turnstile],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
    });
  });

  it("allows eval in `next dev`, and nothing else", async () => {
    const production = await policyFor("production");

    expect(await policyFor("development")).toEqual({
      ...production,
      "script-src": [...production["script-src"], "'unsafe-eval'"],
    });
  });

  // A proxy would be needed only for a nonce.
  it.each(["proxy.ts", "src/proxy.ts"])("adds no %s", (path) => {
    expect(existsSync(new URL(`../${path}`, import.meta.url))).toBe(false);
  });
});
