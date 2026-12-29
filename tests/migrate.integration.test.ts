import { Client } from "pg";
import { afterEach, describe, expect, it } from "vitest";

import { runCommand } from "./support/command";
import { createTestDatabase } from "./support/database";

const unreachable = "postgres://nobody:nothing@127.0.0.1:1/nowhere";

type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;

let database: TestDatabase | undefined;

afterEach(async () => {
  await database?.drop();
  database = undefined;
});

async function query(statement: string): Promise<unknown[]> {
  const client = new Client({ connectionString: database!.url });
  await client.connect();

  try {
    return (await client.query(statement)).rows;
  } finally {
    await client.end();
  }
}

const vectorExtension = () =>
  query("SELECT extname FROM pg_extension WHERE extname = 'vector'");

const appliedMigrations = () =>
  query("SELECT * FROM drizzle.__drizzle_migrations ORDER BY id");

describe("createTestDatabase", () => {
  it("returns a copy of the migrated template", async () => {
    database = await createTestDatabase();

    expect(await vectorExtension()).toEqual([{ extname: "vector" }]);
    expect(await appliedMigrations()).toHaveLength(1);
  });

  it("returns an empty database on request", async () => {
    database = await createTestDatabase({ empty: true });

    expect(await vectorExtension()).toEqual([]);
    await expect(appliedMigrations()).rejects.toThrow("does not exist");
  });
});

describe("npm run db:migrate", { timeout: 60_000 }, () => {
  it("enables vector on an empty database, and a second run changes nothing", async () => {
    database = await createTestDatabase({ empty: true });
    const env = { DATABASE_URL_DIRECT: database.url };

    const first = await runCommand("npm run db:migrate", { env });

    expect(first.succeeded, first.output).toBe(true);
    expect(await vectorExtension()).toEqual([{ extname: "vector" }]);
    const records = await appliedMigrations();
    expect(records).toHaveLength(1);

    const second = await runCommand("npm run db:migrate", { env });

    expect(second.succeeded, second.output).toBe(true);
    expect(await appliedMigrations()).toEqual(records);
  });

  it("connects with DATABASE_URL_DIRECT only", async () => {
    database = await createTestDatabase({ empty: true });

    const result = await runCommand("npm run db:migrate", {
      env: { DATABASE_URL: unreachable, DATABASE_URL_DIRECT: database.url },
    });

    expect(result.succeeded, result.output).toBe(true);
    expect(await vectorExtension()).toEqual([{ extname: "vector" }]);
  });

  it("never falls back to another URL, even a working one", async () => {
    database = await createTestDatabase({ empty: true });

    // The empty value also stops .env.local from filling the variable in.
    const result = await runCommand("npm run db:migrate", {
      env: {
        DATABASE_URL: database.url,
        DATABASE_URL_UNPOOLED: database.url,
        DATABASE_URL_DIRECT: "",
      },
    });

    expect(result.succeeded).toBe(false);
    expect(result.output).toContain("DATABASE_URL_DIRECT is missing");
    expect(await vectorExtension()).toEqual([]);
  });
});
