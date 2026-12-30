import { join } from "node:path";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

import { databaseUrl, runOnServer } from "./server";

// Used by the global setups of Vitest and Playwright (ADR 0010, ADR 0019), so
// it does not import "vitest".

const migrationsFolder = join(__dirname, "../../drizzle");

/**
 * Starts a PostgreSQL container with pgvector on a random port and creates
 * `database` in it, with the committed migrations. The caller calls `stop`.
 * Throws without Docker.
 */
export async function startMigratedDatabase(database: string) {
  const container = await startContainer();

  try {
    const serverUrl = container.getConnectionUri();
    const url = databaseUrl(serverUrl, database);
    await runOnServer(serverUrl, `CREATE DATABASE ${database}`);
    await applyMigrations(url);

    return {
      serverUrl,
      url,
      stop: async () => {
        await container.stop();
      },
    };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

async function startContainer() {
  try {
    return await new PostgreSqlContainer("pgvector/pgvector:pg18").start();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not start the test database container. These tests need Docker: check that it is running. Cause: ${reason}`,
      { cause: error },
    );
  }
}

async function applyMigrations(connectionString: string): Promise<void> {
  const client = new Client({ connectionString });
  await client.connect();

  try {
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    // PostgreSQL cannot copy a database that has an open connection, and the
    // template database of Vitest is copied.
    await client.end();
  }
}
