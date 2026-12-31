import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  ConfigError,
  configGroup,
  parseEnv,
  validateConfig,
} from "@/shared/config";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv } from "./support/turnstile-env";

const schema = z.object({
  EXAMPLE_URL: z.url(),
  EXAMPLE_LIMIT: z.coerce.number().int().positive().default(20),
});

function failureOf(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("expected a ConfigError");
}

afterEach(() => vi.unstubAllEnvs());

describe("environment validation", () => {
  it("returns typed values and defaults for valid input", () => {
    const env = { EXAMPLE_URL: "https://example.com", OTHER: "ignored" };

    expect(parseEnv(schema, env)).toEqual({
      EXAMPLE_URL: "https://example.com",
      EXAMPLE_LIMIT: 20,
    });
  });

  it.each([{}, { EXAMPLE_URL: "" }])("names a missing variable in %o", (env) => {
    const error = failureOf(() => parseEnv(schema, env));

    expect(error.message).toContain("EXAMPLE_URL is missing");
    expect(error.variables).toEqual(["EXAMPLE_URL"]);
  });

  it("uses the default for an empty value", () => {
    const env = { EXAMPLE_URL: "https://example.com", EXAMPLE_LIMIT: "" };

    expect(parseEnv(schema, env).EXAMPLE_LIMIT).toBe(20);
  });

  it("names every malformed variable and never prints its value", () => {
    const env = { EXAMPLE_URL: "hunter2-secret", EXAMPLE_LIMIT: "s3cr3t" };

    const error = failureOf(() => parseEnv(schema, env));
    const printed = `${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;

    expect(error.message).toContain("EXAMPLE_URL is invalid");
    expect(error.message).toContain("EXAMPLE_LIMIT is invalid");
    expect(printed).not.toContain("hunter2");
    expect(printed).not.toContain("s3cr3t");
  });
});

describe("a rule across variables", () => {
  const ruled = z
    .object({ EXAMPLE_A: z.string().optional(), EXAMPLE_B: z.string() })
    .refine((env) => env.EXAMPLE_A === env.EXAMPLE_B, {
      error: (issue) => `bad input ${JSON.stringify(issue.input)}`,
    });

  it("names the variables of the group and no value", () => {
    const env = { EXAMPLE_A: "hunter2", EXAMPLE_B: "s3cr3t" };

    const error = failureOf(() => parseEnv(ruled, env));

    expect(error.message).toBe(
      "Invalid environment: a rule across EXAMPLE_A, EXAMPLE_B failed",
    );
    expect(error.variables).toEqual(["EXAMPLE_A", "EXAMPLE_B"]);
  });
});

describe("configuration groups", () => {
  // The other runtime groups, so that only the database one can fail.
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fake");
    for (const [name, value] of Object.entries({
      ...fakeAdminEnv,
      ...fakeTurnstileEnv,
    })) {
      vi.stubEnv(name, value);
    }
  });

  it("reads nothing until first use, then caches the result", () => {
    const get = configGroup(schema);

    vi.stubEnv("EXAMPLE_URL", "https://first.example.com");
    expect(get().EXAMPLE_URL).toBe("https://first.example.com");

    vi.stubEnv("EXAMPLE_URL", "https://second.example.com");
    expect(get().EXAMPLE_URL).toBe("https://first.example.com");
  });

  it("needs only the variables of the group that is used", () => {
    configGroup(z.object({ EXAMPLE_UNUSED: z.string() }));
    vi.stubEnv("EXAMPLE_URL", "https://example.com");

    expect(() => configGroup(schema)()).not.toThrow();
  });

  it("validates every given group at once", () => {
    const first = configGroup(z.object({ EXAMPLE_FIRST: z.string() }));
    const second = configGroup(z.object({ EXAMPLE_SECOND: z.string() }));
    vi.stubEnv("EXAMPLE_FIRST", "set");

    const error = failureOf(() => validateConfig([first, second]));

    expect(error.variables).toEqual(["EXAMPLE_SECOND"]);
  });

  it("requires DATABASE_URL at server start", () => {
    vi.stubEnv("DATABASE_URL", "");

    const error = failureOf(() => validateConfig());

    expect(error.message).toBe(
      "Invalid environment: DATABASE_URL is missing",
    );
    expect(error.variables).toEqual(["DATABASE_URL"]);
  });

  it("names a malformed DATABASE_URL and not its value", () => {
    vi.stubEnv("DATABASE_URL", "mysql://admin:hunter2@db.example.com/app");

    const error = failureOf(() => validateConfig());
    const printed = `${error.stack} ${JSON.stringify(error)}`;

    expect(error.message).toBe(
      "Invalid environment: DATABASE_URL is invalid",
    );
    expect(printed).not.toContain("hunter2");
    expect(printed).not.toContain("db.example.com");
  });

  it("starts without DATABASE_URL_DIRECT", () => {
    vi.stubEnv("DATABASE_URL", "postgres://user:password@127.0.0.1:5432/app");
    vi.stubEnv("DATABASE_URL_DIRECT", "");

    expect(() => validateConfig()).not.toThrow();
  });
});
