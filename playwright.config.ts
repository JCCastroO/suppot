import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

import { signInAdminEnv } from "./tests/support/admin-env";
import { emptyVariables } from "./tests/support/e2e-env";
import { testTurnstileEnv } from "./tests/support/turnstile-env";

// The tests need no real secret, OpenAI call or .env.local (ADR 0015), but they
// need Docker, for a database of their own (ADR 0019), and Cloudflare, which
// checks the dummy token with the public test secret (ADR 0024).

// Not the port of `npm run dev`.
const port = 3100;
// Browsers accept a Secure cookie on localhost without HTTPS.
const baseURL = `http://localhost:${port}`;

const emptied = emptyVariables(
  readFileSync(join(__dirname, ".env.example"), "utf8"),
);
// The server inherits the one that the global setup sets, and a value in its
// `env` would win over it.
delete emptied.DATABASE_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.e2e.ts",
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL },
  // All tests share one database (ADR 0019).
  workers: 1,
  // Starts the database. It runs before the server of the project starts, and
  // removes the database after that server has stopped.
  globalSetup: "./tests/support/e2e-global-setup.ts",
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // Not at the top level: that server would start before the global setup.
      webServer: {
        // The server of the production image (spec 13). It takes its host and port
        // from `env`.
        command:
          "npm run build && npm run standalone:assemble && node .next/standalone/server.js",
        // Waits for the port only: a server that answers 500 must fail a test,
        // not the start up with a timeout.
        port,
        reuseExistingServer: false,
        timeout: 180_000,
        // Shows the build errors and the server logs.
        stdout: "pipe",
        env: {
          ...emptied,
          AI_PROVIDER: "fake",
          ...signInAdminEnv,
          ...testTurnstileEnv,
          HOSTNAME: "localhost",
          PORT: String(port),
          // Next.js then loads no env file. Otherwise it would apply $ expansion
          // to a value set here, when a file names its variable (ADR 0015).
          __NEXT_PROCESSED_ENV: "true",
        },
      },
    },
  ],
});
