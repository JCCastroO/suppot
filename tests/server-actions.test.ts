import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Server Actions live in files that start with "use server", never inline in a
// component (ADR 0017). The files are found, not listed.

const src = new URL("../src/", import.meta.url);

const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
  .map((path) => ({ path, code: readFileSync(new URL(path, src), "utf8") }));

// The directive on a line of its own. A comment that names it does not count.
const directive = /^[ \t]*["']use server["'];?[ \t]*$/gm;

const actionFiles = sources.filter(({ code }) => code.match(directive));

describe("Server Actions", () => {
  it("are found in the access feature", () => {
    expect(actionFiles.map(({ path }) => path)).toContain(
      "features/access/server/actions.ts",
    );
  });

  it.each(actionFiles)("$path starts with the directive", ({ code }) => {
    expect(code.startsWith('"use server";')).toBe(true);
    expect(code.match(directive)).toHaveLength(1);
  });
});
