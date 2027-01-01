import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const fromRoot = (path: string) =>
  fileURLToPath(new URL(path, import.meta.url));

const integrationTests = "**/*.integration.test.ts";

export default defineConfig({
  resolve: {
    alias: {
      "@": fromRoot("./src"),
      // The real package throws outside a React Server Components build.
      "server-only": fromRoot("./tests/empty-module.ts"),
    },
  },
  test: {
    environment: "node",
    // A fixed zone that is not UTC, whatever the machine has, so that a date shown
    // in local time fails a test also on a CI runner in UTC.
    env: { TZ: "Asia/Kathmandu" },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          exclude: [...configDefaults.exclude, integrationTests],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: [integrationTests],
          // Starts the database container. Runs only if a file is selected.
          globalSetup: ["./tests/support/global-setup.ts"],
        },
      },
    ],
  },
});
