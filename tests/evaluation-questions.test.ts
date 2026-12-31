import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { readPdfPages } from "./support/pdf-pages";

// The pages and passages that the evaluation expects (spec 11), checked on the
// committed demo PDFs. The files are read as data: tests/ may not import
// scripts/, where their schema is.

const root = new URL("../", import.meta.url);

type Entry = {
  id: string;
  answerable: boolean;
  expectedSources: { document: string; page: number }[];
  passage?: string;
};

const entries = ["questions.json", "held-out-questions.json"].flatMap(
  (name) =>
    JSON.parse(
      readFileSync(new URL(`scripts/evaluation/${name}`, root), "utf8"),
    ) as Entry[],
);

const answerable = entries
  .filter((entry) => entry.answerable)
  .map((entry) => [entry.id, entry] as const);

const documents = new Map(
  [
    "refund-policy.pdf",
    "shipping-policy.pdf",
    "warranty-policy.pdf",
    "account-help.pdf",
  ].map((name) => [
    name,
    // Without the footer of each page, which may split a passage.
    readPdfPages(new URL(`fixtures/${name}`, root)).map((lines) =>
      lines.slice(0, -1).join(" "),
    ),
  ]),
);

describe("expected sources of the evaluation questions", () => {
  it.each(answerable)("%s names pages of the demo documents", (_, entry) => {
    for (const { document, page } of entry.expectedSources) {
      expect([...documents.keys()]).toContain(document);
      expect(documents.get(document)![page - 1]).toBeDefined();
    }
  });

  it.each(answerable)("%s has its passage there", (_, entry) => {
    const [first, ...others] = entry.expectedSources;
    // More than one page means one passage that runs over them, in order.
    others.forEach((source, index) => {
      expect(source).toEqual({
        document: first.document,
        page: first.page + index + 1,
      });
    });

    const bodies = entry.expectedSources.map(
      ({ document, page }) => documents.get(document)![page - 1],
    );

    expect(entry.passage).toBeTruthy();
    expect(bodies.join(" ")).toContain(entry.passage);
    // A passage over two pages is complete on neither of them.
    if (bodies.length > 1) {
      for (const body of bodies) expect(body).not.toContain(entry.passage);
    }
  });
});
