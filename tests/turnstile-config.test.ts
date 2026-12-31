import { readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv, testTurnstileEnv } from "./support/turnstile-env";

describe("TURNSTILE_SECRET_KEY at server start", () => {
  // A getter caches its value, so each test loads the module anew.
  const start = async () => {
    vi.resetModules();
    const { validateConfig } = await import("@/shared/config");
    validateConfig();
  };

  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://user:password@127.0.0.1:5432/app");
    vi.stubEnv("AI_PROVIDER", "fake");
    for (const [name, value] of Object.entries(fakeAdminEnv)) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it("starts with it", async () => {
    vi.stubEnv(
      "TURNSTILE_SECRET_KEY",
      fakeTurnstileEnv.TURNSTILE_SECRET_KEY,
    );

    await expect(start()).resolves.toBeUndefined();
  });

  it.each(["", undefined])("is required: %j stops the start", async (value) => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", value);

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      message: "Invalid environment: TURNSTILE_SECRET_KEY is missing",
      variables: ["TURNSTILE_SECRET_KEY"],
    });
  });
});

describe(".env.example", () => {
  const text = readFileSync(
    new URL("../.env.example", import.meta.url),
    "utf8",
  );

  it("leaves it empty and names the public test key in a comment", () => {
    expect(parseEnvFile(text)).toMatchObject({ TURNSTILE_SECRET_KEY: "" });
    expect(text).toContain(testTurnstileEnv.TURNSTILE_SECRET_KEY);
  });
});

describe("the overview of the specs", () => {
  it("introduces the site key in spec 10", () => {
    const overview = readFileSync(
      new URL("../docs/specs/00-overview.md", import.meta.url),
      "utf8",
    );

    expect(overview).toContain("| `TURNSTILE_SITE_KEY` | no | 10 |");
  });
});
