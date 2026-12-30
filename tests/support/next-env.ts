import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The @next/env that Next.js installs: the project does not depend on it.
const nextEnv = createRequire(
  createRequire(import.meta.url).resolve("next/package.json"),
).resolve("@next/env");

const script = `
  const [, loader, folder, name] = process.argv;
  require(loader).loadEnvConfig(folder, false, { info() {}, error: console.error });
  process.stdout.write(process.env[name] ?? "");
`;

/**
 * The value of a variable after Next.js loads an .env.local with this text. It
 * runs in a child process: with NODE_ENV=test, which Vitest sets, .env.local is
 * skipped.
 */
export function loadedByNext(envFile: string, name: string): string {
  const folder = mkdtempSync(join(tmpdir(), "suppot-env-"));

  try {
    writeFileSync(join(folder, ".env.local"), envFile);
    const env = { ...process.env, NODE_ENV: "production" as const };
    // A variable that is already set would win over the file.
    delete (env as Record<string, string>)[name];
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["-e", script, nextEnv, folder, name],
      { env, encoding: "utf8", timeout: 30_000 },
    );
    if (status !== 0) throw new Error(`Loading the env file failed: ${stderr}`);

    return stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
