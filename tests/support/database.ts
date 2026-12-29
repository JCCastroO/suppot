import { randomUUID } from "node:crypto";
import { inject } from "vitest";

import { databaseUrl, runOnServer, templateDatabase } from "./server";

/**
 * A new database for one test file: a copy of the migrated template, or an
 * empty one. Call it in `beforeAll`, and close all connections and call `drop`
 * in `afterAll`. Only `*.integration.test.ts` files have a database server.
 */
export async function createTestDatabase({ empty = false } = {}) {
  const serverUrl = inject("databaseServerUrl");

  if (!serverUrl) {
    throw new Error(
      "No test database server: name the file *.integration.test.ts",
    );
  }

  const name = `test_${randomUUID().replaceAll("-", "")}`;
  const template = empty ? "" : ` TEMPLATE ${templateDatabase}`;
  await runOnServer(serverUrl, `CREATE DATABASE ${name}${template}`);

  return {
    url: databaseUrl(serverUrl, name),
    drop: () => runOnServer(serverUrl, `DROP DATABASE ${name} WITH (FORCE)`),
  };
}
