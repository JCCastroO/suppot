import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";

import packageJson from "../package.json";
import config from "../playwright.config";
import { signInAdminEnv } from "./support/admin-env";
import { testTurnstileEnv } from "./support/turnstile-env";
import { emptyVariables } from "./support/e2e-env";

// The harness of the end-to-end tests (ADR 0015, ADR 0019). `npm run test:e2e`
// runs them.

const root = new URL("../", import.meta.url);

const read = (path: string) => readFileSync(new URL(path, root), "utf8");

const server = config.projects?.[0].webServer;
if (!server || Array.isArray(server)) throw new Error("Expected one server");

describe("the end-to-end harness", () => {
  it("installs Playwright and axe at exact versions", () => {
    for (const name of ["@playwright/test", "@axe-core/playwright"] as const) {
      const version = packageJson.devDependencies[name];

      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(read("docs/adr/0015-end-to-end-accessibility-and-component-tests.md"))
        .toContain(`\`${name}\` ${version}`);
    }
  });

  it("builds the app and starts it on localhost and its own port", () => {
    expect(packageJson.scripts).toMatchObject({
      build: "next build",
      start: "next start",
      "test:e2e": "playwright test",
    });
    expect(server.command).toBe(
      "npm run build && npm run start -- --hostname localhost --port 3100",
    );
    expect(server.port).toBe(3100);
    expect(config.use?.baseURL).toBe("http://localhost:3100");
    expect(server.reuseExistingServer).toBe(false);
  });

  // A top-level server starts before the global setup, so it would have no
  // database, and a build would run even without Docker.
  it("starts the database before the server of the chromium project", () => {
    expect(config.webServer).toBeUndefined();
    expect(config.globalSetup).toBe("./tests/support/e2e-global-setup.ts");
    expect(config.globalTeardown).toBeUndefined();
  });

  it("runs one test at a time, as they share the database", () => {
    expect(config.workers).toBe(1);
    expect(config.projects?.[0].workers).toBeUndefined();
  });

  it("runs the *.e2e.ts files of tests/e2e in Chromium only", () => {
    expect(config.testDir).toBe("./tests/e2e");
    expect(config.testMatch).toBe("**/*.e2e.ts");
    expect(config.projects?.map(({ name }) => name)).toEqual(["chromium"]);
  });

  it("keeps other files, which Vitest might run, out of tests/e2e", () => {
    for (const file of readdirSync(new URL("tests/e2e/", root))) {
      expect(file).toMatch(/\.e2e\.ts$/);
    }
  });

  it("empties every variable of .env.example but DATABASE_URL, and sets its own", () => {
    const names = Object.keys(parseEnv(read(".env.example")));

    expect(names).toContain("DATABASE_URL");
    expect(server.env).toEqual({
      ...Object.fromEntries(
        names
          .filter((name) => name !== "DATABASE_URL")
          .map((name) => [name, ""]),
      ),
      AI_PROVIDER: "fake",
      ...signInAdminEnv,
      ...testTurnstileEnv,
    });
    // Also not empty: it would replace the value of the global setup.
    expect(server.env).not.toHaveProperty("DATABASE_URL");
    expect(server.env?.OPENAI_API_KEY).toBe("");
  });

  it("reads each variable name, also a commented-out one", () => {
    const example = [
      "# Prose with NAME=value inside is not a variable.",
      "PLAIN=value",
      "EMPTY=",
      "  export EXPORTED = 1",
      "# COMMENTED=",
      "#TIGHT=2",
    ].join("\r\n");

    expect(emptyVariables(example)).toEqual({
      PLAIN: "",
      EMPTY: "",
      EXPORTED: "",
      COMMENTED: "",
      TIGHT: "",
    });
  });

  it.each(["test-results", "playwright-report", "blob-report"])(
    "ignores %s in Git",
    (folder) => {
      // git check-ignore exits 0 for an ignored path and 1 otherwise.
      const { status } = spawnSync(
        "git",
        ["check-ignore", "--quiet", "--no-index", `${folder}/file`],
        { cwd: root },
      );

      expect(status).toBe(0);
    },
  );
});
