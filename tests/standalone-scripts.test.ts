import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import packageJson from "../package.json";

// The scripts around the standalone build (spec 13), each run as its command of
// package.json runs it, on a made-up project folder.

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "suppot standalone "));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(project, path)), { recursive: true });
  writeFileSync(join(project, path), text);
};

const read = (path: string) => readFileSync(join(project, path), "utf8");

function run(script: "standalone:assemble" | "start", env = {}) {
  const [node, file] = packageJson.scripts[script].split(" ");
  expect(node).toBe("node");

  return spawnSync(
    process.execPath,
    [fileURLToPath(new URL(`../${file}`, import.meta.url)), project],
    { env: { ...process.env, ...env }, encoding: "utf8", timeout: 30_000 },
  );
}

describe("npm run standalone:assemble", () => {
  beforeEach(() => {
    write(".next/static/chunks/app.js", "app");
    write("public/images/logo.txt", "logo");
    write(".next/standalone/server.js", "server");
  });

  it("copies the static files and public/ into the standalone folder", () => {
    expect(run("standalone:assemble")).toMatchObject({ status: 0 });

    expect(read(".next/standalone/.next/static/chunks/app.js")).toBe("app");
    expect(read(".next/standalone/public/images/logo.txt")).toBe("logo");
    expect(read(".next/standalone/server.js")).toBe("server");
  });

  it("leaves no file of an earlier run that the source no longer has", () => {
    write(".next/standalone/.next/static/chunks/old.js", "old");
    write(".next/standalone/public/old.txt", "old");

    expect(run("standalone:assemble")).toMatchObject({ status: 0 });
    expect(run("standalone:assemble")).toMatchObject({ status: 0 });

    for (const path of ["public/old.txt", ".next/static/chunks/old.js"]) {
      expect(existsSync(join(project, ".next/standalone", path))).toBe(false);
    }
  });

  it("fails without a build", () => {
    rmSync(join(project, ".next"), { recursive: true });

    expect(run("standalone:assemble").status).not.toBe(0);
  });
});

describe("npm start", () => {
  // Stands for the server of the build: it prints what it was given.
  beforeEach(() => {
    write(
      ".next/standalone/server.js",
      `process.stdout.write(JSON.stringify([
        process.env.SUPPOT_FROM_FILE,
        process.env.SUPPOT_HASH,
        process.env.SUPPOT_ALREADY_SET,
      ]));`,
    );
  });

  it("starts server.js with the env files of the project, as Next.js reads them", () => {
    write(".env", "SUPPOT_FROM_FILE=from-env\nSUPPOT_ALREADY_SET=from-env\n");
    write(
      ".env.local",
      "SUPPOT_FROM_FILE=from-env-local\nSUPPOT_HASH=\\$argon2id\\$v=19\n",
    );

    const { status, stdout } = run("start", {
      SUPPOT_ALREADY_SET: "from-shell",
      // Vitest sets "test", with which .env.local is skipped, and the harness
      // of another test may leave the other.
      NODE_ENV: "production",
      __NEXT_PROCESSED_ENV: "",
    });

    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual([
      "from-env-local",
      "$argon2id$v=19",
      "from-shell",
    ]);
  });
});
