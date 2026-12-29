import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Lint does not check the direction inside shared:
// ai/prices <- config <- lib <- db and the rest of ai (ADR 0012 and 0013).

const shared = new URL("../src/shared/", import.meta.url);

/** The imports of a file in shared, with paths into shared relative to it. */
function importsOf(file: string): string[] {
  const url = new URL(file, shared);

  return ts
    .preProcessFile(readFileSync(url, "utf8"), true, true)
    .importedFiles.map(({ fileName }) => {
      if (fileName.startsWith("@/shared/")) return fileName.slice(9);
      if (!fileName.startsWith(".")) return fileName;

      return new URL(fileName, url).href.replace(shared.href, "");
    });
}

function importsIn(folder: string): string[] {
  const files = readdirSync(new URL(`${folder}/`, shared), {
    recursive: true,
    encoding: "utf8",
  }).filter((path) => /\.tsx?$/.test(path));
  expect(files).not.toEqual([]);

  return files.flatMap((path) =>
    importsOf(`${folder}/${path.replaceAll("\\", "/")}`),
  );
}

const within = (folder: string) => (path: string) =>
  path === folder || path.startsWith(`${folder}/`);

describe.each(["config", "lib"])("src/shared/%s", (folder) => {
  it("does not import src/shared/db", () => {
    expect(importsIn(folder).filter(within("db"))).toEqual([]);
  });
});

describe("the price table", () => {
  it("imports nothing", () => {
    expect(importsOf("ai/prices.ts")).toEqual([]);
  });

  it("is all that src/shared/config imports from src/shared/ai", () => {
    expect(importsIn("config").filter(within("ai"))).toEqual(["ai/prices"]);
  });

  it("is in a folder that src/shared/lib does not import", () => {
    expect(importsIn("lib").filter(within("ai"))).toEqual([]);
  });
});
