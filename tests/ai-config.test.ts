import { readdirSync, readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prices } from "@/shared/ai";
import { ConfigError, parseEnv } from "@/shared/config";
import { aiSchema } from "@/shared/config/ai";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv } from "./support/turnstile-env";

const parse = (env: Record<string, string>) => parseEnv(aiSchema, env);

function failureOf(env: Record<string, string>): ConfigError {
  try {
    parse(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("expected a ConfigError");
}

const key = "sk-test-hunter2";

describe("the AI configuration", () => {
  it("has a default for everything but the key", () => {
    expect(parse({ OPENAI_API_KEY: key })).toEqual({
      AI_PROVIDER: "openai",
      OPENAI_API_KEY: key,
      OPENAI_ANSWER_MODEL: "gpt-6-luna",
      OPENAI_REASONING_EFFORT: "none",
      OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
    });
  });

  it("uses the defaults for empty values", () => {
    const env = {
      AI_PROVIDER: "",
      OPENAI_API_KEY: key,
      OPENAI_ANSWER_MODEL: "",
      OPENAI_REASONING_EFFORT: "",
      OPENAI_EMBEDDING_MODEL: "",
    };

    expect(parse(env)).toEqual(parse({ OPENAI_API_KEY: key }));
  });

  it.each(["none", "low", "medium", "high"])("accepts effort %s", (effort) => {
    const env = { OPENAI_API_KEY: key, OPENAI_REASONING_EFFORT: effort };

    expect(parse(env).OPENAI_REASONING_EFFORT).toBe(effort);
  });

  it.each([
    ["AI_PROVIDER", "azure"],
    ["OPENAI_REASONING_EFFORT", "minimal"],
    // Not in the price table.
    ["OPENAI_ANSWER_MODEL", "unknown-model"],
    ["OPENAI_EMBEDDING_MODEL", "unknown-model"],
    ["OPENAI_ANSWER_MODEL", "gpt-5-nano"],
    ["OPENAI_EMBEDDING_MODEL", "gpt-5-nano"],
    // A model of the other kind.
    ["OPENAI_ANSWER_MODEL", "text-embedding-3-small"],
    ["OPENAI_EMBEDDING_MODEL", "gpt-6-luna"],
    // Inherited by every object.
    ["OPENAI_ANSWER_MODEL", "toString"],
    ["OPENAI_EMBEDDING_MODEL", "constructor"],
  ])("rejects %s=%s, naming the variable and no value", (name, value) => {
    const error = failureOf({ OPENAI_API_KEY: key, [name]: value });

    expect(error.message).toBe(`Invalid environment: ${name} is invalid`);
    expect(error.variables).toEqual([name]);
    expect(`${error.stack} ${JSON.stringify(error)}`).not.toContain(key);
  });

  it.each<Record<string, string>>([
    {},
    { AI_PROVIDER: "openai" },
    { AI_PROVIDER: "openai", OPENAI_API_KEY: "" },
  ])("requires the key for OpenAI: %o", (env) => {
    const error = failureOf(env);

    expect(error.message).toBe(
      "Invalid environment: OPENAI_API_KEY is missing",
    );
    expect(error.variables).toEqual(["OPENAI_API_KEY"]);
  });

  it("needs no key for the fake", () => {
    expect(parse({ AI_PROVIDER: "fake" }).OPENAI_API_KEY).toBeUndefined();
  });

  it("accepts the values of a copied .env.example, with no key", () => {
    const example = parseEnvFile(
      readFileSync(new URL("../.env.example", import.meta.url), "utf8"),
    ) as Record<string, string>;

    expect(example.AI_PROVIDER).toBe("fake");
    expect(example.OPENAI_API_KEY).toBe("");
    expect(() => parse(example)).not.toThrow();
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
    for (const name of Object.keys(aiSchema.shape)) vi.stubEnv(name, "");
    for (const [name, value] of Object.entries({
      ...fakeAdminEnv,
      ...fakeTurnstileEnv,
    })) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it("reports a missing key", async () => {
    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      variables: ["OPENAI_API_KEY"],
    });
  });

  it("reports an invalid value", async () => {
    vi.stubEnv("AI_PROVIDER", "fake");
    vi.stubEnv("OPENAI_ANSWER_MODEL", "gpt-5-nano");

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      variables: ["OPENAI_ANSWER_MODEL"],
    });
  });

  it("starts with the fake and no key", async () => {
    vi.stubEnv("AI_PROVIDER", "fake");

    await expect(start()).resolves.toBeUndefined();
  });
});

describe("the price table", () => {
  it("holds the checked prices in millionths of a dollar", () => {
    expect(prices).toEqual({
      checkedOn: "2026-12-29",
      embedding: { "text-embedding-3-small": { input: 20_000 } },
      answer: { "gpt-6-luna": { input: 100_000, output: 500_000 } },
    });
  });
});

describe("model names and reasoning effort", () => {
  it("are written only in the configuration and the price table", () => {
    const src = new URL("../src/", import.meta.url);
    const allowed = ["shared/config/ai.ts", "shared/ai/prices.ts"];
    const written =
      /\bgpt-\d|text-embedding-|effort\w*["']?\s*[:=]\s*["'](none|low|medium|high)\b/i;

    const offenders = readdirSync(src, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
      .filter((path) => !allowed.includes(path))
      .filter((path) => written.test(readFileSync(new URL(path, src), "utf8")));

    expect(offenders).toEqual([]);
  });
});
