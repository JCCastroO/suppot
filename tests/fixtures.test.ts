import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import packageJson from "../package.json";

import { readPdfPages } from "./support/pdf-pages";

// The demo documents of fixtures/, checked on the committed PDFs.

const root = new URL("../", import.meta.url);

const names = [
  "refund-policy.pdf",
  "shipping-policy.pdf",
  "warranty-policy.pdf",
  "account-help.pdf",
];

const documents = new Map(
  names.map((name) => [
    name,
    readPdfPages(new URL(`fixtures/${name}`, root)),
  ]),
);

const footer = /^Northwind Outfitters customer help - Page (\d+) of (\d+)$/;

function linesOf(name: string): string[][] {
  const pages = documents.get(name);
  if (!pages) throw new Error(`Unknown document ${name}`);
  return pages;
}

// The text of a page without its footer.
function bodyOf(name: string, page: number): string {
  return linesOf(name)[page - 1].slice(0, -1).join(" ");
}

const allText = names
  .flatMap((name) => linesOf(name).map((lines) => lines.join(" ")))
  .join(" ");

// The rows of the first table under a heading of fixtures/README.md.
function noteRows(heading: string): string[][] {
  const note = readFileSync(new URL("fixtures/README.md", root), "utf8");
  const section = note.split(`## ${heading}`)[1].split("\n## ")[0];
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

const questions = noteRows("Answerable questions");

describe("demo documents", () => {
  it.each(names)("%s has 2 to 4 pages of text", (name) => {
    const pages = linesOf(name);

    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.length).toBeLessThanOrEqual(4);
    pages.forEach((_, index) => {
      expect(bodyOf(name, index + 1).length).toBeGreaterThan(200);
    });
  });

  it.each(names)("%s ends each page with the numbered footer", (name) => {
    const pages = linesOf(name);

    pages.forEach((lines, index) => {
      expect(lines.at(-1)?.match(footer)?.slice(1)).toEqual([
        String(index + 1),
        String(pages.length),
      ]);
      expect(lines.filter((line) => footer.test(line))).toHaveLength(1);
    });
  });

  it.each([
    ["Can I return shoes I've already worn?", "refund-policy.pdf", 2],
    ["How long does delivery take?", "shipping-policy.pdf", 1],
    ["What does the warranty cover?", "warranty-policy.pdf", 1],
    ["How do I reset my password?", "account-help.pdf", 1],
  ])("answers %s", (question, file, page) => {
    expect(questions).toContainEqual([
      question,
      file,
      String(page),
      expect.any(String),
    ]);
  });

  it("answers the question about worn shoes only on page 2", () => {
    expect(bodyOf("refund-policy.pdf", 2)).toContain("unworn");
    expect(bodyOf("refund-policy.pdf", 1)).not.toMatch(/worn|shoes/i);
  });

  it("says refund and never money back", () => {
    expect(linesOf("refund-policy.pdf").flat().join(" ")).toMatch(/refund/i);
    expect(allText).not.toMatch(/money[\s-]*back/i);
  });

  it("gives more than 14 days to ask for a refund", () => {
    const days = bodyOf("refund-policy.pdf", 1).match(
      /You have (\d+) days from the day your order is delivered to ask for a refund/,
    )?.[1];

    expect(Number(days)).toBeGreaterThan(14);
  });

  it("holds delivery times by region in a table, one row on each line", () => {
    const lines = linesOf("shipping-policy.pdf")[0];
    const start = lines.indexOf(
      "Region Standard delivery Express delivery Standard cost",
    );

    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start + 1, start + 6)).toEqual([
      "Contiguous United States 3 to 5 days 1 to 2 days USD 6.95",
      "Alaska and Hawaii 6 to 9 days 2 to 3 days USD 14.95",
      "Canada 5 to 8 days 2 to 4 days USD 12.95",
      "United Kingdom 7 to 10 days Not available USD 18.95",
      "European Union 8 to 12 days Not available USD 19.95",
    ]);
  });

  it("continues an explanation from page 1 of the warranty on page 2", () => {
    const end = linesOf("warranty-policy.pdf")[0].at(-2);
    const start = linesOf("warranty-policy.pdf")[1][0];

    expect(end).toMatch(/If neither is possible, we$/);
    expect(start).toMatch(/^issue a refund of the price you paid\./);
  });

  it("uses one contact address, written whole", () => {
    const addresses = allText.match(/\S+@\S+/g) ?? [];

    expect(addresses.length).toBeGreaterThan(0);
    for (const address of addresses) {
      expect(address.replace(/\.$/, "")).toBe(
        "support@northwind-outfitters.example",
      );
    }
  });
});

describe("note about the demo documents", () => {
  it("lists 14 answerable questions", () => {
    expect(questions).toHaveLength(14);
    expect(new Set(questions.map(([question]) => question)).size).toBe(14);
  });

  it.each(questions)("has the answer to %s", (_, file, pages, passage) => {
    const [first, last = first] = pages.split("-").map(Number);
    const bodies = Array.from({ length: last - first + 1 }, (_, index) =>
      bodyOf(file, first + index),
    );

    expect(bodies.join(" ")).toContain(passage);
    // A passage over two pages is complete on neither of them.
    if (bodies.length > 1) {
      for (const body of bodies) expect(body).not.toContain(passage);
    }
  });

  it("lists at least 3 topics left out, each with a file and page", () => {
    const topics = noteRows("Topics left out on purpose");

    expect(topics.length).toBeGreaterThanOrEqual(3);
    for (const [, file, page] of topics) {
      expect(linesOf(file).length).toBeGreaterThanOrEqual(Number(page));
    }
  });

  it.each([
    ["gift cards", /gift/i],
    ["exchanges", /exchang|another size/i],
    ["price matching", /price[\s-]*(match|adjust)/i],
    ["physical stores", /in[\s-]store|physical store|pick[\s-]*up/i],
  ])("leaves out %s", (_, words) => {
    expect(allText).not.toMatch(words);
  });
});

describe("sources of the demo documents", () => {
  it.each(names)("%s matches the pages and headings of its source", (name) => {
    const source = new URL(
      `fixtures/source/${name.replace(".pdf", ".html")}`,
      root,
    );
    expect(existsSync(source)).toBe(true);

    const pages = readFileSync(source, "utf8")
      .split('<div class="page">')
      .slice(1);
    const headings = (html: string) =>
      [...html.matchAll(/<h[12]>(.*?)<\/h[12]>/g)].map((match) => match[1]);

    expect(linesOf(name)).toHaveLength(pages.length);
    pages.forEach((page, index) => {
      expect(linesOf(name)[index]).toEqual(
        expect.arrayContaining(headings(page)),
      );
    });
  });

  it("are printed by npm run fixtures:print", () => {
    expect(packageJson.scripts).toHaveProperty(
      "fixtures:print",
      "tsx scripts/print-fixtures.ts",
    );
  });
});

describe("Git settings for the demo documents", () => {
  it.each(names)("treats %s as binary", (name) => {
    const { stdout } = spawnSync(
      "git",
      ["check-attr", "binary", "text", "--", `fixtures/${name}`],
      { cwd: root, encoding: "utf8" },
    );

    expect(stdout).toContain("binary: set");
    expect(stdout).toContain("text: unset");
  });
});
