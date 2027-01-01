import { cpSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import packageJson from "../package.json";

import { projectRoot, runCommand } from "./support/command";
import { createTestDatabase } from "./support/database";

// `npm run conversations:delete-old` as it is (ADR 0028). It deletes data, so it
// runs in a copy of the project with no .env.local, and gets the URL of a test
// database.

const links = ["node_modules", "src", "scripts"];
const openPool = pathToFileURL(
  join(projectRoot, "tests/support/open-pool.mjs"),
).href;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let folder: string;

beforeAll(async () => {
  database = await createTestDatabase();
  folder = mkdtempSync(join(tmpdir(), "suppot-delete-"));
  for (const file of ["package.json", "tsconfig.json"]) {
    cpSync(join(projectRoot, file), join(folder, file));
  }
  for (const link of links) {
    symlinkSync(join(projectRoot, link), join(folder, link), "junction");
  }
});

afterAll(async () => {
  if (folder) {
    // The links first, so that nothing behind them can be deleted.
    for (const link of links) unlinkSync(join(folder, link));
    rmSync(folder, { recursive: true, force: true });
  }
  await database?.drop();
});

async function query<Row>(statement: string): Promise<Row[]> {
  const client = new Client({ connectionString: database.url });
  await client.connect();

  try {
    return (await client.query(statement)).rows as Row[];
  } finally {
    await client.end();
  }
}

const run = (args = "", url = database.url) =>
  runCommand(`npm run --silent conversations:delete-old${args}`, {
    cwd: folder,
    // Reports a pool that the script left open.
    env: { DATABASE_URL: url, NODE_OPTIONS: `--import=${openPool}` },
  });

const addConversation = (age: string) =>
  query(
    `INSERT INTO conversations (visitor_id, created_at)
     VALUES (gen_random_uuid(), now() - interval '${age}')`,
  );

/** The one log line of a run, without what the logger adds to every line. */
function logged(output: string) {
  const { level, time, pid, hostname, ...fields } = JSON.parse(output.trim());
  expect([level, time, pid, hostname]).not.toContain(undefined);
  return fields;
}

describe("npm run conversations:delete-old", { timeout: 90_000 }, () => {
  it("is the script, with the react-server condition", () => {
    expect(packageJson.scripts["conversations:delete-old"]).toBe(
      "tsx --conditions=react-server scripts/delete-old-conversations.ts",
    );
  });

  it("deletes the old conversations and logs only the count", async () => {
    await addConversation("91 days");
    await addConversation("89 days");

    const first = await run();
    const second = await run();

    expect(first.succeeded).toBe(true);
    expect(logged(first.output)).toEqual({
      deletedConversations: 1,
      msg: "Old conversations deleted",
    });
    expect(second.succeeded).toBe(true);
    expect(logged(second.output)).toEqual({
      deletedConversations: 0,
      msg: "Old conversations deleted",
    });
    expect(await query("SELECT count(*)::int AS n FROM conversations")).toEqual(
      [{ n: 1 }],
    );
  });

  it("deletes nothing when it is given an argument", async () => {
    await addConversation("91 days");

    // Without the `--`, npm keeps the flag and the script gets no argument.
    for (const args of [" -- --dry-run", " --dry-run"]) {
      const result = await run(args);

      expect(result.succeeded, args).toBe(false);
      expect(result.output.trim(), args).toBe(
        "Usage: npm run conversations:delete-old",
      );
    }
    expect(
      await query(
        "SELECT count(*)::int AS n FROM conversations WHERE created_at < now() - interval '90 days'",
      ),
    ).toEqual([{ n: 1 }]);
  });

  it("prints only the name and code of a failure, and fails", async () => {
    const result = await run("", "postgres://admin:s3cret@127.0.0.1:1/app");

    expect(result.succeeded).toBe(false);
    expect(result.output.trim()).toBe(
      "Unexpected error: name=Error code=ECONNREFUSED",
    );
  });
});
