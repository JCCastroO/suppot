import { defineConfig } from "drizzle-kit";

// Relative paths to these two files: the config index imports "server-only",
// which throws outside Next.js.
import { directDatabaseUrlSchema } from "./src/shared/config/database";
import { parseEnv } from "./src/shared/config/env";

// A variable that is already set wins over the file.
try {
  process.loadEnvFile(".env.local");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

// argv is [node, drizzle-kit, command, ...]. Only `generate` needs no database.
const dbCredentials =
  process.argv[2] === "generate"
    ? undefined
    : {
        url: parseEnv(directDatabaseUrlSchema, process.env).DATABASE_URL_DIRECT,
      };

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/shared/db/schema.ts",
  out: "./drizzle",
  ...(dbCredentials && { dbCredentials }),
});
