import { readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnv } from "@/shared/config";
import { retrievalSchema } from "@/shared/config/retrieval";

import { fakeAdminEnv } from "./support/admin-env";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const parse = (env: Record<string, string>) => parseEnv(retrievalSchema, env);

describe("the retrieval configuration", () => {
  it.each<Record<string, string>>([{}, { RETRIEVAL_TOP_K: "" }])(
    "returns 5 chunks by default: %o",
    (env) => {
      expect(parse(env)).toEqual({ RETRIEVAL_TOP_K: 5 });
    },
  );

  it.each(["1", "7", "20"])("accepts %s", (value) => {
    expect(parse({ RETRIEVAL_TOP_K: value })).toEqual({
      RETRIEVAL_TOP_K: Number(value),
    });
  });

  it.each(["0", "21", "-1", "2.5", "five", " "])("rejects %j", (value) => {
    expect(() => parse({ RETRIEVAL_TOP_K: value })).toThrow(
      "Invalid environment: RETRIEVAL_TOP_K is invalid",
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
    for (const [name, value] of Object.entries(fakeAdminEnv)) {
      vi.stubEnv(name, value);
    }
  });

  afterEach(() => vi.unstubAllEnvs());

  it("stops on an invalid value and names the variable", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "21");

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      message: "Invalid environment: RETRIEVAL_TOP_K is invalid",
      variables: ["RETRIEVAL_TOP_K"],
    });
  });

  it("starts without the variable", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "");

    await expect(start()).resolves.toBeUndefined();
  });
});

describe("the documentation", () => {
  it("lists the variable in .env.example, with no value", () => {
    expect(parseEnvFile(read(".env.example")).RETRIEVAL_TOP_K).toBe("");
  });

  it("says stage 05 in the variable table", () => {
    expect(read("docs/specs/00-overview.md")).toContain(
      "| `RETRIEVAL_TOP_K` | no | 05 | Default 5 |",
    );
  });
});
