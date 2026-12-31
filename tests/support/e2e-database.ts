import { Client } from "pg";

// The data of the end-to-end tests, written with SQL: they import nothing from
// src/ (ADR 0015). The tests share one database, so a test that needs data calls
// `resetDatabase` first (ADR 0019).

export type NewDocument = {
  name: string;
  status: "processing" | "ready" | "failed";
  pageCount?: number;
  errorCode?: string;
};

/** Deletes the rows of every table. The migration history is not in "public". */
export async function resetDatabase(): Promise<void> {
  await withClient((client) =>
    client.query(`
      DO $$
      BEGIN
        EXECUTE (
          SELECT 'TRUNCATE ' || string_agg(format('%I', tablename), ', ') || ' CASCADE'
          FROM pg_tables
          WHERE schemaname = 'public'
        );
      END $$
    `),
  );
}

/** Inserts one document, without chunks, and returns its id. */
export async function insertDocument({
  name,
  status,
  pageCount,
  errorCode,
}: NewDocument): Promise<string> {
  const { rows } = await withClient((client) =>
    client.query<{ id: string }>(
      `INSERT INTO documents (name, status, page_count, error_code)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [name, status, pageCount ?? null, errorCode ?? null],
    ),
  );

  return rows[0].id;
}

/** Ends the processing of a document, as a finished import does. */
export async function markDocumentReady(
  id: string,
  pageCount: number,
): Promise<void> {
  await withClient((client) =>
    client.query(
      "UPDATE documents SET status = 'ready', page_count = $2 WHERE id = $1",
      [id, pageCount],
    ),
  );
}

/**
 * Sets the cost of the global row of a UTC day, as YYYY-MM-DD. The cost of
 * that row is what counts against the monthly cap.
 */
export async function setGlobalCost(
  date: string,
  costMicros: number,
): Promise<void> {
  await withClient((client) =>
    client.query(
      `INSERT INTO usage_daily (date, subject, cost_micros)
       VALUES ($1, 'global', $2)
       ON CONFLICT (date, subject)
       DO UPDATE SET cost_micros = excluded.cost_micros`,
      [date, costMicros],
    ),
  );
}

export async function deleteGlobalRow(date: string): Promise<void> {
  await withClient((client) =>
    client.query(
      "DELETE FROM usage_daily WHERE date = $1 AND subject = 'global'",
      [date],
    ),
  );
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  // Never DATABASE_URL, which may be the database of a developer.
  const connectionString = process.env.E2E_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "E2E_DATABASE_URL is not set. Only the global setup of `npm run test:e2e` sets it.",
    );
  }

  const client = new Client({ connectionString });
  await client.connect();

  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
