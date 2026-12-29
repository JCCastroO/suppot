import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { runCommand } from "./support/command";
import { createProjectCopy } from "./support/project-copy";

// drizzle-kit runs in a copy of the project, without a database and without
// the developer's .env.local.

let project: ReturnType<typeof createProjectCopy>;

beforeAll(() => {
  project = createProjectCopy();
});

afterAll(() => project?.remove());

const run = (command: string, env: Record<string, string> = {}) =>
  runCommand(command, { cwd: project.folder, env });

const migrationFiles = () =>
  readdirSync(join(project.folder, "drizzle"), { recursive: true }).sort();

describe("drizzle.config.ts", { timeout: 60_000 }, () => {
  it("lets db:generate run with no database, file or variable", async () => {
    const before = migrationFiles();

    const result = await run("npm run db:generate");

    expect(result.succeeded, result.output).toBe(true);
    expect(result.output).toContain("No schema changes");
    expect(migrationFiles()).toEqual(before);
  });

  it.each(["migrate", "push", "pull", "check", "up", "export", "studio"])(
    "requires DATABASE_URL_DIRECT for drizzle-kit %s",
    async (command) => {
      const result = await run(`npx --no-install drizzle-kit ${command}`);

      expect(result.succeeded).toBe(false);
      expect(result.output).toContain("DATABASE_URL_DIRECT is missing");
    },
  );

  it.each([
    "hunter2-not-a-url",
    "postgres:hunter2",
    "mysql://user:hunter2@127.0.0.1:3306/db",
    "postgres://user:hunter2@127.0.0.1:not-a-port/db",
  ])("names a malformed variable without its value: %s", async (value) => {
    const result = await run("npm run db:migrate", {
      DATABASE_URL_DIRECT: value,
    });

    expect(result.succeeded).toBe(false);
    expect(result.output).toContain("DATABASE_URL_DIRECT is invalid");
    expect(result.output).not.toContain("hunter2");
  });

  describe("with an .env.local", () => {
    // The file's value is malformed, so the output shows which value was read.
    beforeAll(() => {
      writeFileSync(
        join(project.folder, ".env.local"),
        "DATABASE_URL_DIRECT=from-the-file\n",
      );
    });

    let result: Awaited<ReturnType<typeof run>>;

    afterEach(() => expect(result.succeeded).toBe(false));

    it("reads the variable from it", async () => {
      result = await run("npm run db:migrate");

      expect(result.output).toContain("DATABASE_URL_DIRECT is invalid");
    });

    it("keeps a variable that is already set", async () => {
      // Set and empty: reported as missing, not as the invalid file value.
      result = await run("npm run db:migrate", { DATABASE_URL_DIRECT: "" });

      expect(result.output).toContain("DATABASE_URL_DIRECT is missing");
    });
  });
});
