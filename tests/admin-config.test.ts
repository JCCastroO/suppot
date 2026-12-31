import { readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import { ConfigError, parseEnv } from "@/shared/config";
import { adminPasswordSchema } from "@/shared/config/admin-password";
import { sessionSchema } from "@/shared/config/session";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv } from "./support/turnstile-env";
import { loadedByNext } from "./support/next-env";

const { ADMIN_PASSWORD_HASH: hash, SESSION_SECRET: secret } = fakeAdminEnv;

function failureOf(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("expected a ConfigError");
}

const everythingIn = (error: ConfigError) =>
  `${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;

const rejected = (name: string, value: string) => {
  const schema: z.ZodType =
    name === "SESSION_SECRET" ? sessionSchema : adminPasswordSchema;
  const error = failureOf(() => parseEnv(schema, { [name]: value }));

  expect(error.message).toBe(`Invalid environment: ${name} is invalid`);
  expect(error.variables).toEqual([name]);
  return everythingIn(error);
};

describe("ADMIN_PASSWORD_HASH", () => {
  it("accepts a complete Argon2id hash", () => {
    const env = { ADMIN_PASSWORD_HASH: hash };

    expect(parseEnv(adminPasswordSchema, env)).toEqual(env);
  });

  it.each([
    "m=65536,t=3,p=4",
    "m=1000,t=1,p=1",
    "m=99999,t=99,p=99",
  ])("accepts other cost parameters: %s", (parameters) => {
    const env = {
      ADMIN_PASSWORD_HASH: hash.replace("m=19456,t=2,p=1", parameters),
    };

    expect(parseEnv(adminPasswordSchema, env)).toEqual(env);
  });

  it("rejects a hash damaged by $ expansion", () => {
    // What Next.js makes of the hash when its $ are not escaped.
    const damaged = loadedByNext(
      `ADMIN_PASSWORD_HASH=${hash}\n`,
      "ADMIN_PASSWORD_HASH",
    );
    expect(damaged).not.toBe(hash);
    expect(damaged).not.toBe("");

    expect(rejected("ADMIN_PASSWORD_HASH", damaged)).not.toContain(damaged);
  });

  it("rejects a hash that still has its \\$ escapes", () => {
    const escaped = hash.replaceAll("$", "\\$");

    expect(rejected("ADMIN_PASSWORD_HASH", escaped)).not.toContain("AAAA");
  });

  it.each([
    ["argon2i", hash.replace("argon2id", "argon2i")],
    ["argon2d", hash.replace("argon2id", "argon2d")],
    ["bcrypt", `$2b$10$${"A".repeat(53)}`],
    ["scrypt", `$scrypt$ln=16,r=8,p=1$${"A".repeat(22)}$${"A".repeat(43)}`],
  ])("rejects a hash of %s", (_, value) => {
    expect(rejected("ADMIN_PASSWORD_HASH", value)).not.toContain("AAAA");
  });

  it.each([
    ["only the prefix", "$argon2id$"],
    ["no hash part", hash.slice(0, hash.lastIndexOf("$"))],
    ["a cut off hash", hash.slice(0, -1)],
    ["text before it", `x${hash}`],
    ["text after it", `${hash} `],
    ["an extra character at the end", `${hash}A`],
    ["a last character that no hash ends with", `${hash.slice(0, -1)}B`],
    ["a hash part pasted twice", hash + "A".repeat(43)],
    ["a salt that is too short", hash.replace("p=1$A", "p=1$")],
    ["a salt that is too long", hash.replace("p=1$", "p=1$A")],
    [
      "a last character that no salt ends with",
      hash.replace(`p=1$${"A".repeat(22)}`, `p=1$${"A".repeat(21)}B`),
    ],
    ["no memory", hash.replace("m=19456", "m=0")],
    ["too little memory", hash.replace("m=19456", "m=999")],
    ["memory with a leading zero", hash.replace("m=19456", "m=0999")],
    ["too much memory", hash.replace("m=19456", "m=100000")],
    ["no iterations", hash.replace("t=2", "t=0")],
    ["too many iterations", hash.replace("t=2", "t=100")],
    ["no parallelism", hash.replace("p=1", "p=0")],
    ["too much parallelism", hash.replace("p=1", "p=100")],
    ["a plain password", "hunter2-hunter2"],
  ])("rejects %s", (_, value) => {
    rejected("ADMIN_PASSWORD_HASH", value);
  });
});

describe("SESSION_SECRET", () => {
  it.each([32, 100])("accepts %i characters", (length) => {
    const env = { SESSION_SECRET: "s".repeat(length) };

    expect(parseEnv(sessionSchema, env)).toEqual(env);
  });

  it("rejects 31 characters and prints no value", () => {
    const value = "s3cr3t".padEnd(31, "x");

    expect(rejected("SESSION_SECRET", value)).not.toContain("s3cr3t");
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
    vi.stubEnv("RETRIEVAL_TOP_K", "");
    vi.stubEnv("ADMIN_PASSWORD_HASH", hash);
    vi.stubEnv("SESSION_SECRET", secret);
    for (const [name, value] of Object.entries(fakeTurnstileEnv)) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it("starts with both variables", async () => {
    await expect(start()).resolves.toBeUndefined();
  });

  it.each([
    ["ADMIN_PASSWORD_HASH", "", "missing"],
    ["ADMIN_PASSWORD_HASH", "hunter2-hunter2", "invalid"],
    ["SESSION_SECRET", "", "missing"],
    ["SESSION_SECRET", "hunter2", "invalid"],
  ])("fails with %s=%j, as %s", async (name, value, problem) => {
    vi.stubEnv(name, value);

    const error = await start().then(
      () => undefined,
      (reason: ConfigError) => reason,
    );

    expect(error).toMatchObject({
      name: "ConfigError",
      message: `Invalid environment: ${name} is ${problem}`,
      variables: [name],
    });
    expect(everythingIn(error!)).not.toContain("hunter2");
  });

  it("checks them last, the password hash before the secret", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "21");
    vi.stubEnv("ADMIN_PASSWORD_HASH", "");
    vi.stubEnv("SESSION_SECRET", "");

    await expect(start()).rejects.toMatchObject({
      variables: ["RETRIEVAL_TOP_K"],
    });
    vi.stubEnv("RETRIEVAL_TOP_K", "");
    await expect(start()).rejects.toMatchObject({
      variables: ["ADMIN_PASSWORD_HASH"],
    });
  });
});

describe(".env.example", () => {
  const text = readFileSync(
    new URL("../.env.example", import.meta.url),
    "utf8",
  );

  it("leaves both variables empty", () => {
    expect(parseEnvFile(text)).toMatchObject({
      ADMIN_PASSWORD_HASH: "",
      SESSION_SECRET: "",
    });
  });

  it("says how to create each, with the \\$ rule", () => {
    expect(text).toContain("npm run hash-password");
    expect(text).toContain("written as \\$");
    expect(text).toContain("randomBytes(32)");
  });
});
