import { readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnv } from "@/shared/config";
import { usageSchema } from "@/shared/config/usage";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv } from "./support/turnstile-env";

const parse = (env: Record<string, string>) => parseEnv(usageSchema, env);

describe("the usage configuration", () => {
  it.each<Record<string, string>>([{}, { MONTHLY_COST_CAP_USD: "" }])(
    "caps a month at 3 dollars by default: %o",
    (env) => {
      expect(parse(env)).toEqual({
        monthlyCostCapMicros: 3_000_000,
        visitorDailyLimit: 20,
        ipDailyLimit: 60,
      });
    },
  );

  it.each<[string, number]>([
    ["0", 0],
    ["0.0", 0],
    ["3", 3_000_000],
    ["12.5", 12_500_000],
    ["0.000001", 1],
    ["1.000001", 1_000_001],
    // Multiplied as decimals, these give 8199999.999999999 and
    // 1004999.9999999999.
    ["8.2", 8_200_000],
    ["1.005", 1_005_000],
    ["1000000", 1_000_000_000_000],
  ])("reads %s as %i millionths", (value, micros) => {
    expect(parse({ MONTHLY_COST_CAP_USD: value })).toEqual({
      monthlyCostCapMicros: micros,
      visitorDailyLimit: 20,
      ipDailyLimit: 60,
    });
  });

  it.each([
    "-1",
    "-0",
    "+3",
    "0.0000001",
    "3.0000000",
    "3,5",
    "3.",
    ".5",
    "1e3",
    "0x10",
    "Infinity",
    "NaN",
    "three",
    "$3",
    " ",
    " 3",
    "3 ",
    "3\n",
    // Too large to be counted exactly in millionths.
    "10000000000",
  ])("rejects %j", (value) => {
    expect(() => parse({ MONTHLY_COST_CAP_USD: value })).toThrow(
      "Invalid environment: MONTHLY_COST_CAP_USD is invalid",
    );
  });
});

describe.each<[string, "visitorDailyLimit" | "ipDailyLimit", number]>([
  ["VISITOR_DAILY_LIMIT", "visitorDailyLimit", 20],
  ["IP_DAILY_LIMIT", "ipDailyLimit", 60],
])("%s", (name, key, fallback) => {
  it.each<string | undefined>([undefined, ""])(
    "has a default when %j",
    (value) => {
      const env: Record<string, string> =
        value === undefined ? {} : { [name]: value };

      expect(parse(env)[key]).toBe(fallback);
    },
  );

  it.each([
    ["1", 1],
    ["250", 250],
  ])("reads %s", (value, limit) => {
    expect(parse({ [name]: value })[key]).toBe(limit);
  });

  it.each([
    "0",
    "-1",
    "+5",
    "1.5",
    "20.0",
    "1e3",
    "0x10",
    "Infinity",
    "twenty",
    " ",
    " 20",
    "20\n",
    // Too large to be counted exactly.
    "9007199254740993",
  ])("rejects %j", (value) => {
    expect(() => parse({ [name]: value })).toThrow(
      `Invalid environment: ${name} is invalid`,
    );
  });
});

describe("at server start", () => {
  // A getter caches its value, so each test loads the module anew.
  const start = async () => {
    vi.resetModules();
    const { validateConfig } = await import("@/shared/config");
    validateConfig();
  };

  beforeEach(() => {
    vi.stubEnv("DATABASE_URL", "postgres://user:password@127.0.0.1:5432/app");
    vi.stubEnv("AI_PROVIDER", "fake");
    for (const [name, value] of Object.entries({
      ...fakeAdminEnv,
      ...fakeTurnstileEnv,
    })) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it("stops on an invalid cap and names the variable", async () => {
    vi.stubEnv("MONTHLY_COST_CAP_USD", "-3");

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      message: "Invalid environment: MONTHLY_COST_CAP_USD is invalid",
      variables: ["MONTHLY_COST_CAP_USD"],
    });
  });

  it.each(["VISITOR_DAILY_LIMIT", "IP_DAILY_LIMIT"])(
    "stops on an invalid %s and names it",
    async (name) => {
      vi.stubEnv(name, "0");

      await expect(start()).rejects.toMatchObject({
        name: "ConfigError",
        message: `Invalid environment: ${name} is invalid`,
        variables: [name],
      });
    },
  );

  it("starts without the variables", async () => {
    vi.stubEnv("MONTHLY_COST_CAP_USD", "");
    vi.stubEnv("VISITOR_DAILY_LIMIT", "");
    vi.stubEnv("IP_DAILY_LIMIT", "");

    await expect(start()).resolves.toBeUndefined();
  });
});

describe("the documentation", () => {
  it.each(["MONTHLY_COST_CAP_USD", "VISITOR_DAILY_LIMIT", "IP_DAILY_LIMIT"])(
    "lists %s in .env.example, with no value",
    (name) => {
      const path = new URL("../.env.example", import.meta.url);
      const example = parseEnvFile(readFileSync(path, "utf8"));

      expect(example[name]).toBe("");
    },
  );
});
