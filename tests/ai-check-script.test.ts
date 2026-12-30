import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import packageJson from "../package.json";

// The script of `npm run ai:check`, run in a folder with its own .env.local and,
// for OpenAI, with a stubbed transport.

const root = fileURLToPath(new URL("../", import.meta.url));
const stub = pathToFileURL(join(root, "tests/support/stub-openai.mjs")).href;

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "suppot-ai-check-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function check(envFile: string | undefined, args: string[] = []) {
  if (envFile !== undefined) {
    writeFileSync(join(folder, ".env.local"), envFile);
  }
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(AI_|OPENAI_|ADMIN_|SESSION_)/.test(name),
    ),
  ) as NodeJS.ProcessEnv;

  return spawnSync(
    process.execPath,
    [
      join(root, "node_modules/tsx/dist/cli.mjs"),
      "--conditions=react-server",
      `--tsconfig=${join(root, "tsconfig.json")}`,
      `--import=${stub}`,
      join(root, "scripts/ai-check.ts"),
      ...args,
    ],
    { cwd: folder, env, encoding: "utf8", timeout: 30_000 },
  );
}

const openai = "AI_PROVIDER=openai\nOPENAI_API_KEY=sk-test-0123456789\n";

describe("npm run ai:check", () => {
  it("runs the script with the react-server condition", () => {
    expect(packageJson.scripts).toHaveProperty(
      "ai:check",
      "tsx --conditions=react-server scripts/ai-check.ts",
    );
  });

  // No run here has ADMIN_PASSWORD_HASH or SESSION_SECRET.
  it("prints the vector lengths, the answer and both usages", () => {
    const { status, stdout, stderr } = check(openai);

    expect(stderr).toBe("");
    expect(stdout.split("\n")).toEqual([
      "Vector lengths: 1536, 1536",
      "Embedding usage: 12 input, 0 output tokens",
      "Answer:",
      "one two",
      "Answer usage: 21 input, 7 output tokens",
      "",
    ]);
    expect(status).toBe(0);
  });

  it("stops after the first text with --cancel", () => {
    const { status, stdout, stderr } = check(openai, ["--cancel"]);

    expect(stderr).toBe("");
    expect(stdout).toContain("Answer:\none \nCancelled after the first text");
    expect(stdout).not.toContain("two");
    expect(status).toBe(0);
  });

  it("stops with a clear message when the provider is the fake", () => {
    const { status, stdout, stderr } = check("AI_PROVIDER=fake\n");

    expect(stderr).toContain("AI_PROVIDER is fake");
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it("names a missing key, and prints no value", () => {
    const { status, stderr } = check("AI_PROVIDER=openai\n");

    expect(stderr).toContain("OPENAI_API_KEY is missing");
    expect(status).toBe(1);
  });

  it("says so when there is no .env.local", () => {
    const { status, stderr } = check(undefined);

    expect(stderr).toContain("Could not read .env.local");
    expect(status).toBe(1);
  });
});
