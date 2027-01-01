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
  const [, loader, folder, ...names] = process.argv;
  require(loader).loadEnvConfig(folder, false, { info() {}, error: console.error });
  process.stdout.write(
    JSON.stringify(Object.fromEntries(names.map((name) => [name, process.env[name] ?? ""]))),
  );
`;

/**
 * The value of a variable after Next.js loads an .env.local with this text. It
 * runs in a child process: with NODE_ENV=test, which Vitest sets, .env.local is
 * skipped.
 */
export function loadedByNext(envFile: string, name: string): string {
  // A variable that is already set would win over the file.
  return load(envFile, [name], { [name]: undefined })[name];
}

/**
 * The values of the variables of `set` in a process that starts with them, after
 * Next.js loads the env files: an .env.local with this text, or none.
 */
export function keptByNext(
  envFile: string | undefined,
  set: Record<string, string>,
): Record<string, string> {
  return load(envFile, Object.keys(set), set);
}

function load(
  envFile: string | undefined,
  names: string[],
  set: Record<string, string | undefined>,
): Record<string, string> {
  const folder = mkdtempSync(join(tmpdir(), "suppot-env-"));

  try {
    if (envFile !== undefined) {
      writeFileSync(join(folder, ".env.local"), envFile);
    }
    const env = {
      ...process.env,
      // With it, no env file would be loaded.
      __NEXT_PROCESSED_ENV: undefined,
      ...set,
      NODE_ENV: "production" as const,
    };
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["-e", script, nextEnv, folder, ...names],
      { env, encoding: "utf8", timeout: 30_000 },
    );
    if (status !== 0) throw new Error(`Loading the env file failed: ${stderr}`);

    return JSON.parse(stdout);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
