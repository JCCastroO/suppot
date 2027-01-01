import { readFileSync } from "node:fs";
import { parseEnv as parseEnvFile } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseEnv } from "@/shared/config";
import { retrievalSchema } from "@/shared/config/retrieval";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv } from "./support/turnstile-env";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const parse = (env: Record<string, string>) => parseEnv(retrievalSchema, env);
const defaults = { RETRIEVAL_TOP_K: 5, RETRIEVAL_MIN_SIMILARITY: 0.3 };

describe("the retrieval configuration", () => {
  it.each<Record<string, string>>([{}, { RETRIEVAL_TOP_K: "" }])(
    "returns 5 chunks by default: %o",
    (env) => {
      expect(parse(env)).toEqual({ ...defaults, RETRIEVAL_TOP_K: 5 });
    },
  );

  it.each(["1", "7", "20"])("accepts %s", (value) => {
    expect(parse({ RETRIEVAL_TOP_K: value })).toEqual({
      ...defaults,
      RETRIEVAL_TOP_K: Number(value),
    });
  });

  it.each(["0", "21", "-1", "2.5", "five", " "])("rejects %j", (value) => {
    expect(() => parse({ RETRIEVAL_TOP_K: value })).toThrow(
      "Invalid environment: RETRIEVAL_TOP_K is invalid",
    );
  });

  it.each<Record<string, string>>([{}, { RETRIEVAL_MIN_SIMILARITY: "" }])(
    "requires a similarity of 0.3 by default: %o",
    (env) => {
      expect(parse(env)).toEqual(defaults);
    },
  );

  it.each(["0", "0.55", "1"])("accepts a similarity of %s", (value) => {
    expect(parse({ RETRIEVAL_MIN_SIMILARITY: value })).toEqual({
      ...defaults,
      RETRIEVAL_MIN_SIMILARITY: Number(value),
    });
  });

  // Number() reads blank text as 0, which would let every chunk pass.
  it.each(["-0.1", "1.01", "30", "0,3", "high", "NaN", " ", "\t", "\n"])(
    "rejects a similarity of %j",
    (value) => {
      expect(() => parse({ RETRIEVAL_MIN_SIMILARITY: value })).toThrow(
        "Invalid environment: RETRIEVAL_MIN_SIMILARITY is invalid",
      );
    },
  );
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

  it("stops on an invalid value and names the variable", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "21");

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      message: "Invalid environment: RETRIEVAL_TOP_K is invalid",
      variables: ["RETRIEVAL_TOP_K"],
    });
  });

  it("stops on a blank similarity and names the variable", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "");
    vi.stubEnv("RETRIEVAL_MIN_SIMILARITY", " ");

    await expect(start()).rejects.toMatchObject({
      name: "ConfigError",
      message: "Invalid environment: RETRIEVAL_MIN_SIMILARITY is invalid",
      variables: ["RETRIEVAL_MIN_SIMILARITY"],
    });
  });

  it("starts without the variables", async () => {
    vi.stubEnv("RETRIEVAL_TOP_K", "");
    vi.stubEnv("RETRIEVAL_MIN_SIMILARITY", "");

    await expect(start()).resolves.toBeUndefined();
  });
});

describe("the documentation", () => {
  it("lists the variable in .env.example, with no value", () => {
    expect(parseEnvFile(read(".env.example")).RETRIEVAL_TOP_K).toBe("");
  });

  it("lists the similarity in .env.example, with no value", () => {
    const example = parseEnvFile(read(".env.example"));

    expect(example.RETRIEVAL_MIN_SIMILARITY).toBe("");
  });

  it("shows the default similarity in the variable table", () => {
    expect(read("docs/specs/00-overview.md")).toContain(
      "| `RETRIEVAL_MIN_SIMILARITY` | no | 08 | Default 0.3 ([ADR 0027](../adr/0027-similarity-threshold.md)) |",
    );
  });

  it("has the scores of the baseline report in ADR 0027", () => {
    const report: {
      questions: {
        id: string;
        answerable: boolean;
        result: { chunks: { similarity: number }[] };
      }[];
    } = JSON.parse(read("docs/eval/2026-12-31T20-17-13Z-baseline.json"));
    const scores = report.questions.map(({ id, answerable, result }) => ({
      id,
      answerable,
      best: result.chunks[0].similarity,
    }));
    const adr = read("docs/adr/0027-similarity-threshold.md");

    expect(scores).toHaveLength(20);
    for (const { id, answerable, best } of scores) {
      expect(adr).toContain(
        `| ${id} | ${answerable ? "yes" : "no"} | ${best.toFixed(4)} |`,
      );
    }
    for (const threshold of [0.2, 0.25, 0.3, 0.35, 0.4, 0.45]) {
      const blocked = scores.filter(
        (score) => score.answerable && score.best < threshold,
      );
      const reaching = scores.filter(
        (score) => !score.answerable && score.best >= threshold,
      );

      expect(adr).toContain(
        `| ${threshold.toFixed(2)} | ${blocked.length} | ${reaching.length} |`,
      );
    }
  });

  it("says stage 05 in the variable table", () => {
    expect(read("docs/specs/00-overview.md")).toContain(
      "| `RETRIEVAL_TOP_K` | no | 05 | Default 5 |",
    );
  });
});
