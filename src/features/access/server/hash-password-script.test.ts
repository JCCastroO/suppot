import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verify } from "@node-rs/argon2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { adminPasswordSchema } from "@/shared/config/admin-password";

import { loadedByNext } from "../../../../tests/support/next-env";

// The script of `npm run hash-password`. It is tested here, because only this
// feature uses the Argon2 library, which checks the printed hash.

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const fakeTerminal = pathToFileURL(
  join(root, "tests/support/fake-terminal.mjs"),
).href;

let folder: string;

beforeAll(() => {
  // Holds no .env.local.
  folder = mkdtempSync(join(tmpdir(), "suppot-hash-"));
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

function run(
  input: string,
  { args = [] as string[], terminal = false } = {},
) {
  return spawnSync(
    process.execPath,
    [
      join(root, "node_modules/tsx/dist/cli.mjs"),
      "--conditions=react-server",
      `--tsconfig=${join(root, "tsconfig.json")}`,
      ...(terminal ? [`--import=${fakeTerminal}`] : []),
      join(root, "scripts/hash-password.ts"),
      ...args,
    ],
    {
      cwd: folder,
      // Nothing of the project: the script needs no variable.
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
      } as unknown as NodeJS.ProcessEnv,
      input,
      encoding: "utf8",
      timeout: 30_000,
    },
  );
}

const password = " correct horse battery ";
const twice = (value: string) => `${value}\n${value}\n`;

/** The two printed forms of the hash. */
function printedBy(stdout: string) {
  const lines = stdout.split("\n");
  expect(lines).toEqual([
    "For .env.local (each $ escaped):",
    expect.stringMatching(/^ADMIN_PASSWORD_HASH=/),
    "",
    "For Azure Key Vault or a process environment variable (not escaped):",
    expect.stringMatching(/^\$argon2id\$/),
    "",
  ]);
  return { line: lines[1], hash: lines[4] };
}

describe("npm run hash-password", { timeout: 60_000 }, () => {
  it("runs the script with the react-server condition", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );

    expect(scripts["hash-password"]).toBe(
      "tsx --conditions=react-server scripts/hash-password.ts",
    );
  });

  it("prints a hash of the password from standard input, and not the password", async () => {
    const { status, stdout, stderr } = run(twice(password));

    expect(status).toBe(0);
    expect(stderr).toBe("Password: \nRepeat the password: \n");
    const { line, hash } = printedBy(stdout);
    expect(await verify(hash, password)).toBe(true);
    expect(await verify(hash, password.trim())).toBe(false);
    expect(line).toBe(`ADMIN_PASSWORD_HASH=${hash.replaceAll("$", "\\$")}`);
    expect(line.match(/(?<!\\)\$/)).toBeNull();
    expect(stdout + stderr).not.toContain(password.trim());
  });

  it("prints a line that Next.js loads from .env.local as the hash", () => {
    const { line, hash } = printedBy(run(twice(password)).stdout);

    const loaded = loadedByNext(`${line}\n`, "ADMIN_PASSWORD_HASH");

    expect(loaded).toBe(hash);
    expect(
      adminPasswordSchema.safeParse({ ADMIN_PASSWORD_HASH: loaded }).success,
    ).toBe(true);
  });

  it.each([
    ["one argument", ["hunter2-hunter2"]],
    ["two arguments", ["--password", "hunter2-hunter2"]],
  ])("prints how to use it with %s", (_, args) => {
    const { status, stdout, stderr } = run(twice(password), { args });

    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "Usage: npm run hash-password\nIt takes no argument: it asks for the password.\n",
    );
  });

  it.each([
    [
      "a mismatch",
      "hunter2-hunter2\nhunter2-hunter3\n",
      "The two passwords are not the same.",
    ],
    [
      "a mismatch of one space",
      "hunter2-hunter2\nhunter2-hunter2 \n",
      "The two passwords are not the same.",
    ],
    [
      "11 characters",
      twice("hunter2-hun"),
      "The password needs at least 12 characters.",
    ],
    [
      "257 characters",
      twice("hunter2".padEnd(257, "x")),
      "The password can have at most 256 characters.",
    ],
    ["no input", "", "Cancelled: no hash was made."],
    ["one line only", "hunter2-hunter2\n", "Cancelled: no hash was made."],
  ])("rejects %s", (_, input, message) => {
    const { status, stdout, stderr } = run(input);

    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain(message);
    expect(stderr).not.toContain("hunter2");
  });

  // A pipe read as a terminal. A real terminal is checked by hand.
  describe("in a terminal", () => {
    it("shows nothing that is typed and restores the echo", async () => {
      const { status, stdout, stderr } = run(`${password}\r${password}\r`, {
        terminal: true,
      });

      expect(status).toBe(0);
      expect(stderr).toBe(
        "<raw:true>Password: \nRepeat the password: \n<raw:false>",
      );
      expect(await verify(printedBy(stdout).hash, password)).toBe(true);
      expect(stdout).not.toContain(password.trim());
    });

    it("stops on Ctrl+C and restores the echo", () => {
      const { status, stdout, stderr } = run("hunter2\x03", {
        terminal: true,
      });

      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toBe(
        "<raw:true>Password: <raw:false>\nCancelled: no hash was made.\n",
      );
    });

    it("does not bring the first password back with the up arrow", () => {
      const { status, stderr } = run(`${password}\r\x1b[A\r`, {
        terminal: true,
      });

      expect(status).toBe(1);
      expect(stderr).toContain("The two passwords are not the same.");
    });
  });
});
