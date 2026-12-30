// The app's connection pool (ADR 0012). Nothing is read or opened on import,
// because `next build` loads the route modules without variables.
import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { getDatabaseConfig } from "@/shared/config";
import { logger } from "@/shared/lib/logger";

// On globalThis in every environment: hot reload evaluates this module again,
// and a production build may hold more than one copy of it.
const globalForPool = globalThis as typeof globalThis & { suppotPool?: Pool };

export function getPool(): Pool {
  return (globalForPool.suppotPool ??= createPool());
}

/** Ends the pool, if one was created, so that a script can end (ADR 0012). */
export async function closePool(): Promise<void> {
  const pool = globalForPool.suppotPool;
  delete globalForPool.suppotPool;
  await pool?.end();
}

/** Call it when a query runs, never at module level. */
export function getDb(): NodePgDatabase {
  return drizzle(getPool());
}

function createPool(): Pool {
  // No statement_timeout or options: a transaction pooler can reject startup
  // parameters.
  const pool = new Pool({
    connectionString: getDatabaseConfig().DATABASE_URL,
    // The default waits forever. Also covers waiting for a free connection.
    connectionTimeoutMillis: 5000,
  });

  // A lost idle connection. The pool has already discarded it.
  pool.on("error", (error) => {
    logger.error({ err: error }, "Lost an idle database connection");
  });
  // The pool stops listening while a client is checked out, and an unhandled
  // "error" event ends the process. Nothing to do here: the holder's current
  // or next query fails.
  pool.on("connect", (client) => {
    client.on("error", () => {});
  });

  return pool;
}
