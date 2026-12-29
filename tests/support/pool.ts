import type { Pool } from "pg";

/** Ends the app's pool, so that the next `getPool()` creates a new one. */
export async function closePool(): Promise<void> {
  const global = globalThis as { suppotPool?: Pool };

  await global.suppotPool?.end();
  delete global.suppotPool;
}
