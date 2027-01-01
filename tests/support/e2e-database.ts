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

export type NewExchange = {
  question: string;
  /** Without one, the question has no reply. */
  reply?: {
    outcome: "answered" | "not_found" | "error";
    content: string;
    /** Saved without a chunk, as after their document was deleted. */
    sources?: {
      documentName: string;
      page: number;
      excerpt: string;
      score: number;
    }[];
  };
};

/**
 * Inserts a conversation and returns its id. Its questions are a second apart,
 * from `createdAt` on.
 */
export async function insertConversation({
  visitorId,
  createdAt,
  exchanges,
}: {
  visitorId: string;
  createdAt: Date;
  exchanges: NewExchange[];
}): Promise<string> {
  return withClient(async (client) => {
    const insert = async (sql: string, values: unknown[]) =>
      (await client.query<{ id: string }>(`${sql} RETURNING id`, values))
        .rows[0].id;
    const conversationId = await insert(
      "INSERT INTO conversations (visitor_id, created_at) VALUES ($1, $2)",
      [visitorId, createdAt],
    );
    const insertMessage = `INSERT INTO messages
      (conversation_id, role, content, outcome, reply_to_id, created_at)
      VALUES ($1, $2, $3, $4, $5, $6)`;

    for (const [index, { question, reply }] of exchanges.entries()) {
      const askedAt = new Date(createdAt.getTime() + index * 1000);
      const questionId = await insert(insertMessage, [
        conversationId,
        "user",
        question,
        null,
        null,
        askedAt,
      ]);
      if (!reply) continue;

      const replyId = await insert(insertMessage, [
        conversationId,
        "assistant",
        reply.content,
        reply.outcome,
        questionId,
        askedAt,
      ]);
      for (const [position, source] of (reply.sources ?? []).entries()) {
        await insert(
          `INSERT INTO message_sources
            (message_id, citation_number, document_name, page, excerpt, score)
            VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            replyId,
            position + 1,
            source.documentName,
            source.page,
            source.excerpt,
            source.score,
          ],
        );
      }
    }
    return conversationId;
  });
}

/** The ids of the visitors and the hashes of their addresses, unprefixed. */
export async function visitorIdentifiers(): Promise<string[]> {
  const { rows } = await withClient((client) =>
    client.query<{ value: string }>(
      `SELECT visitor_id::text AS value FROM conversations
       UNION
       SELECT regexp_replace(subject, '^(ip|visitor):', '')
       FROM usage_daily WHERE subject <> 'global'`,
    ),
  );

  return rows.map(({ value }) => value);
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
