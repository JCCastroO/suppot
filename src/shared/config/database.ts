// Also loaded by drizzle.config.ts, outside Next.js: no "server-only" here.
import { z } from "zod";

// Query parameters such as sslmode are part of a valid URL.
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/ });

/** The app's connection (pooled on Neon). */
export const databaseUrlSchema = z.object({ DATABASE_URL: postgresUrl });

/** The connection for migrations only (direct on Neon). */
export const directDatabaseUrlSchema = z.object({
  DATABASE_URL_DIRECT: postgresUrl,
});
