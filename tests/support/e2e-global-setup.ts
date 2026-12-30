import { startMigratedDatabase } from "./database-container";

// The global setup of Playwright (ADR 0019). It runs before the server of the
// project starts, which inherits process.env, and so do the test workers.

/**
 * A database of its own for one run. It replaces the values of the developer's
 * shell, or fails. Playwright calls the returned function after it has stopped
 * the server, also when a test failed.
 */
export default async function setup() {
  const { url, stop } = await startMigratedDatabase("suppot_e2e");
  // For the server.
  process.env.DATABASE_URL = url;
  // For the data helper of the tests, which only this setup may point to a
  // database.
  process.env.E2E_DATABASE_URL = url;

  return stop;
}
