import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

import { signInAdminEnv } from "./tests/support/admin-env";
import { emptyVariables } from "./tests/support/e2e-env";

// The tests need no real secret, OpenAI call, Docker or .env.local (ADR 0015).

// Not the port of `npm run dev`.
const port = 3100;
// Browsers accept a Secure cookie on localhost without HTTPS.
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.e2e.ts",
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && npm run start -- --hostname localhost --port ${port}`,
    // Waits for the port only: a server that answers 500 must fail a test, not
    // the start up with a timeout.
    port,
    reuseExistingServer: false,
    timeout: 180_000,
    // Shows the build errors and the server logs.
    stdout: "pipe",
    env: {
      ...emptyVariables(
        readFileSync(join(__dirname, ".env.example"), "utf8"),
      ),
      AI_PROVIDER: "fake",
      // Nothing listens on port 1.
      DATABASE_URL: "postgres://e2e:e2e@127.0.0.1:1/e2e",
      ...signInAdminEnv,
    },
  },
});
