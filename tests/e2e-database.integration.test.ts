import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createTestDatabase } from "./support/database";
import {
  insertDocument,
  markDocumentReady,
  resetDatabase,
} from "./support/e2e-database";

// The data helper of the end-to-end tests (ADR 0019).

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let client: Client;

beforeAll(async () => {
  database = await createTestDatabase();
  client = new Client({ connectionString: database.url });
  await client.connect();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await client?.end();
  await database?.drop();
});

const count = async (table: string) =>
  (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

describe("the data of the end-to-end tests", () => {
  it.each(["processing", "ready", "failed"] as const)(
    "inserts a %s document",
    async (status) => {
      vi.stubEnv("E2E_DATABASE_URL", database.url);
      await resetDatabase();

      const id = await insertDocument({ name: "manual.pdf", status });

      const { rows } = await client.query(
        "SELECT id, name, status, page_count, error_code FROM documents",
      );
      expect(rows).toEqual([
        { id, name: "manual.pdf", status, page_count: null, error_code: null },
      ]);
    },
  );

  it("inserts the page count and the error code", async () => {
    vi.stubEnv("E2E_DATABASE_URL", database.url);
    await resetDatabase();

    await insertDocument({
      name: "scan.pdf",
      status: "failed",
      pageCount: 4,
      errorCode: "NO_TEXT_FOUND",
    });

    const { rows } = await client.query(
      "SELECT page_count, error_code FROM documents",
    );
    expect(rows).toEqual([{ page_count: 4, error_code: "NO_TEXT_FOUND" }]);
  });

  it("marks one document as ready, with its page count", async () => {
    vi.stubEnv("E2E_DATABASE_URL", database.url);
    await resetDatabase();
    const id = await insertDocument({ name: "a.pdf", status: "processing" });
    await insertDocument({ name: "b.pdf", status: "failed" });

    await markDocumentReady(id, 7);

    const { rows } = await client.query(
      "SELECT name, status, page_count FROM documents ORDER BY name",
    );
    expect(rows).toEqual([
      { name: "a.pdf", status: "ready", page_count: 7 },
      { name: "b.pdf", status: "failed", page_count: null },
    ]);
  });

  it("empties every table, also those that no document owns", async () => {
    vi.stubEnv("E2E_DATABASE_URL", database.url);
    await insertDocument({ name: "old.pdf", status: "ready" });
    await client.query(`
      INSERT INTO conversations (visitor_id) VALUES (gen_random_uuid());
      INSERT INTO usage_daily (date, subject) VALUES ('2026-01-01', 'test');
    `);

    await resetDatabase();

    for (const table of ["documents", "conversations", "usage_daily"]) {
      expect(await count(table)).toBe(0);
    }
    // The migrations are still recorded.
    expect(await count("drizzle.__drizzle_migrations")).toBeGreaterThan(0);
  });

  it.each([
    ["resetDatabase", () => resetDatabase()],
    ["insertDocument", () => insertDocument({ name: "a.pdf", status: "ready" })],
    ["markDocumentReady", () => markDocumentReady("any", 1)],
  ])("stops %s without E2E_DATABASE_URL", async (_, use) => {
    vi.stubEnv("E2E_DATABASE_URL", database.url);
    await resetDatabase();
    await insertDocument({ name: "kept.pdf", status: "ready" });
    // DATABASE_URL, the one that must never be used instead, is set.
    vi.stubEnv("DATABASE_URL", database.url);
    vi.stubEnv("E2E_DATABASE_URL", undefined);

    await expect(use()).rejects.toThrow("E2E_DATABASE_URL is not set");
    expect(await count("documents")).toBe(1);
  });
});
