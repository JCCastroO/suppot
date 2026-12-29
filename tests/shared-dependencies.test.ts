import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Lint does not check the direction inside shared: config <- lib <- db
// (ADR 0012).

const shared = new URL("../src/shared/", import.meta.url);

describe.each(["config", "lib"])("src/shared/%s", (folder) => {
  it("does not import src/shared/db", () => {
    const root = new URL(`${folder}/`, shared);
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((path) => /\.tsx?$/.test(path))
      .map((path) => path.replaceAll("\\", "/"));
    expect(files).not.toEqual([]);

    const imports = files.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(new URL(file, root), "utf8"), true, true)
        .importedFiles.map(({ fileName }) => fileName),
    );

    expect(
      imports.filter((path) => /^(@\/shared|\.\.?(\/\.\.)*)\/db(\/|$)/.test(path)),
    ).toEqual([]);
  });
});
