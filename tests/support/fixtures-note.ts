import { readFileSync } from "node:fs";

const note = new URL("../../fixtures/README.md", import.meta.url);

/** The rows of the first table under a heading of fixtures/README.md. */
export function noteRows(heading: string): string[][] {
  const section = readFileSync(note, "utf8")
    .split(`## ${heading}`)[1]
    .split("\n## ")[0];

  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}
