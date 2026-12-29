import "server-only";

import { logger } from "@/shared/lib/logger";
import { err, ok, type Result } from "@/shared/lib/result";

import { getPool } from "./client";

// With the pool's 5 s to get a connection, a check ends within 10 s.
// `query_timeout` is the driver's limit, not a Promise.race: on timeout the pool
// destroys the connection instead of keeping it busy. The types of `pg` lack it,
// so the query is not written inline.
const readinessQuery = { text: "select 1", query_timeout: 3000 };

/** Whether the database answers. A failure is logged here. */
export async function checkDatabase(): Promise<
  Result<void, "SERVICE_UNAVAILABLE">
> {
  try {
    await getPool().query(readinessQuery);

    return ok(undefined);
  } catch (error) {
    logger.error({ err: error }, "Database check failed");

    return err("SERVICE_UNAVAILABLE", "The service is temporarily unavailable.");
  }
}
