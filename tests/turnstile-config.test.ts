import { readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv, testTurnstileEnv } from "./support/turnstile-env";

describe.each([
  "TURNSTILE_SECRET_KEY",
  "TURNSTILE_SITE_KEY",
] as const)("%s at server start", (name) => {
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

  beforeEach(() => {
    for (const [variable, value] of Object.entries(fakeTurnstileEnv)) {
      vi.stubEnv(variable, value);
    }
  });

  it("starts with it", async () => {
    await expect(start()).resolves.toBeUndefined();
  });

  it.each(["", undefined])("is required: %j stops the start", async (value) => {
    vi.stubEnv(name, value);

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      message: `Invalid environment: ${name} is missing`,
      variables: [name],
    });
  });
});

describe("getTurnstileSiteKeyConfig", () => {
  afterEach(() => vi.unstubAllEnvs());

  // The page passes the result to the browser (ADR 0025).
  it("gives the site key and not the secret", async () => {
    for (const [name, value] of Object.entries(fakeTurnstileEnv)) {
      vi.stubEnv(name, value);
    }
    vi.resetModules();
    const { getTurnstileSiteKeyConfig } = await import("@/shared/config");

    expect(getTurnstileSiteKeyConfig()).toStrictEqual({
      TURNSTILE_SITE_KEY: fakeTurnstileEnv.TURNSTILE_SITE_KEY,
    });
  });
});

describe(".env.example", () => {
  const text = readFileSync(
    new URL("../.env.example", import.meta.url),
    "utf8",
  );

  it.each(["TURNSTILE_SECRET_KEY", "TURNSTILE_SITE_KEY"] as const)(
    "leaves %s empty and names the public test key in a comment",
    (name) => {
      expect(parseEnvFile(text)).toMatchObject({ [name]: "" });
      expect(text).toMatch(
        new RegExp(`^#.*\\b${testTurnstileEnv[name]}\\b`, "m"),
      );
    },
  );
});

describe("the README", () => {
  const readme = readFileSync(
    new URL("../README.md", import.meta.url),
    "utf8",
  ).replace(/\s+/g, " ");

  it("says that an older .env.local needs the site key", () => {
    expect(readme).toMatch(
      /An `\.env\.local` from before [^.]*`TURNSTILE_SITE_KEY`/,
    );
    expect(readme).toContain(
      `TURNSTILE_SITE_KEY=${testTurnstileEnv.TURNSTILE_SITE_KEY}`,
    );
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
