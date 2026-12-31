import { existsSync, readdirSync, statSync } from "node:fs";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);

const features = ["knowledge", "chat", "usage", "access"];

describe("folder structure", () => {
  it.each([
    "src/app/(public)/page.tsx",
    "src/app/admin",
    "src/app/api",
    ...features.flatMap((name) => [
      `src/features/${name}/index.ts`,
      `src/features/${name}/server`,
      `src/features/${name}/ui`,
    ]),
    "src/shared/config",
    "src/shared/db",
    "src/shared/ai",
    "src/shared/lib",
    "src/shared/ui",
    "docs/adr",
    "tests",
  ])("has %s", (path) => {
    expect(existsSync(new URL(path, root))).toBe(true);
  });

  it("keeps only routing files in src/app", () => {
    // Next.js file conventions, the global stylesheet and Git placeholders.
    const routingFile =
      /^((page|layout|template|loading|error|global-error|not-found|global-not-found|forbidden|unauthorized|default|route)\.tsx?|globals\.css|favicon\.ico|icon\.svg|\.gitkeep)$/;
    const app = new URL("src/app/", root);

    const otherFiles = readdirSync(app, { recursive: true, encoding: "utf8" })
      .filter((path) => statSync(new URL(path.replaceAll("\\", "/"), app)).isFile())
      .filter((path) => !routingFile.test(basename(path)));

    expect(otherFiles).toEqual([]);
  });
});
