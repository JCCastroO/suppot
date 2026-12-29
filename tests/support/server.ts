import { Client } from "pg";

// Shared by the global setup and the test files, so it does not import "vitest".

/** The database that holds the committed migrations and is only ever copied. */
export const templateDatabase = "suppot_template";

export function databaseUrl(serverUrl: string, database: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

/** Runs one statement on its own connection and closes it. */
export async function runOnServer(
  connectionString: string,
  statement: string,
): Promise<void> {
  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
