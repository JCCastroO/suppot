import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fromRoot = (path: string) =>
  fileURLToPath(new URL(path, import.meta.url));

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
  },
});
