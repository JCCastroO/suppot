import { fileURLToPath } from "node:url";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import type { TestProject } from "vitest/node";

import { databaseUrl, runOnServer, templateDatabase } from "./server";

declare module "vitest" {
  interface ProvidedContext {
    databaseServerUrl: string;
  }
}

const migrationsFolder = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

/** One container per run. Throws, and so fails the run, without Docker. */
export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer(
    "pgvector/pgvector:pg18",
  ).start();

  try {
    const serverUrl = container.getConnectionUri();
    await createTemplate(serverUrl);
    project.provide("databaseServerUrl", serverUrl);
  } catch (error) {
    await container.stop();
    throw error;
  }

  return async () => {
    await container.stop();
  };
}

async function createTemplate(serverUrl: string): Promise<void> {
  await runOnServer(serverUrl, `CREATE DATABASE ${templateDatabase}`);

  const client = new Client({
    connectionString: databaseUrl(serverUrl, templateDatabase),
  });
  await client.connect();

  try {
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    // PostgreSQL cannot copy a database that has an open connection.
    await client.end();
  }
}
