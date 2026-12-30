import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { chunkPages, type ChunkedDocument } from "./chunk-pages";
import { countTokens } from "./count-tokens";
import type { PdfPage } from "./pdf-reply";
import { readPdfPages } from "./read-pdf-pages";

const page = (number: number, ...paragraphs: string[]): PdfPage => ({
  page: number,
  paragraphs: paragraphs.map((paragraph) => paragraph.split("\n")),
});

function chunked(pages: PdfPage[]): ChunkedDocument {
  const result = chunkPages(pages);
  if (!result.ok) throw new Error(`Failed with ${result.error.code}`);
  return result.value;
}

const sentences = (name: string, count: number) =>
  Array.from(
    { length: count },
    (_, n) => `The ${name} rule ${n} explains how an order is returned.`,
  ).join(" ");

describe("chunkPages", () => {
  it("joins lines with a line break and paragraphs with an empty line", () => {
    const { chunks } = chunked([page(1, "Title", "Row 1\nRow 2")]);

    expect(chunks.map(({ content }) => content)).toEqual([
      "Title\n\nRow 1\nRow 2",
    ]);
  });

  it("gives each chunk the number of its one page", () => {
    const { chunks } = chunked([
      page(1, sentences("first", 80)),
      page(2, sentences("second", 80)),
    ]);

    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.content).toContain(chunk.page === 1 ? "first" : "second");
      expect(chunk.content).not.toContain(
        chunk.page === 1 ? "second" : "first",
      );
    }
  });

  it("does not overlap chunks of different pages", () => {
    const { chunks } = chunked([page(1, "Alpha text."), page(2, "Beta text.")]);

    expect(chunks.map(({ content }) => content)).toEqual([
      "Alpha text.",
      "Beta text.",
    ]);
  });

  it("numbers positions across the document, with pages never decreasing", () => {
    const { chunks } = chunked([
      page(1, sentences("a", 80)),
      page(2),
      page(3, sentences("b", 80)),
      page(4, "End."),
    ]);

    expect(chunks.map(({ position }) => position)).toEqual(
      chunks.map((_, index) => index),
    );
    const numbers = chunks.map((chunk) => chunk.page);
    expect(numbers).toEqual(numbers.toSorted((a, b) => a - b));
    // The empty page has no chunk and the later pages keep their numbers.
    expect([...new Set(numbers)]).toEqual([1, 3, 4]);
  });

  it("counts the tokens of each chunk and of all of them", () => {
    const { chunks, tokenCount } = chunked([page(1, sentences("a", 120))]);

    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBe(countTokens(chunk.content));
      expect(chunk.tokenCount).toBeLessThanOrEqual(500);
    }
    expect(tokenCount).toBe(
      chunks.reduce((total, chunk) => total + chunk.tokenCount, 0),
    );
  });

  it.each([
    ["no pages", []],
    ["empty pages, as of a scanned PDF", [page(1), page(2)]],
    ["only NUL characters and spaces", [page(1, "\0 \0", "  ")]],
    ["only repeated lines", [page(1, "Page 1"), page(2, "Page 2")]],
  ])("fails with NO_TEXT_FOUND: %s", (_, pages) => {
    expect(chunkPages(pages)).toMatchObject({
      ok: false,
      error: { code: "NO_TEXT_FOUND" },
    });
  });

  it("chunks text that looks like a special token as plain text", () => {
    const text = "<|endoftext|> <|im_start|> <|fim_prefix|> <|endofprompt|>";

    expect(chunked([page(1, text)]).chunks[0]).toMatchObject({
      content: text,
      tokenCount: countTokens(text),
    });
    expect(countTokens("<|endoftext|>")).toBeGreaterThan(1);
  });
});

describe("chunks of the demo documents", () => {
  const folder = new URL("../../../../fixtures/", import.meta.url);
  const names = readdirSync(folder).filter((name) => name.endsWith(".pdf"));

  it("are checked for all four", () => {
    expect(names).toHaveLength(4);
  });

  it.each(names)("of %s have their pages and no footer", async (name) => {
    const reply = await readPdfPages(
      new Uint8Array(readFileSync(new URL(name, folder))),
    );
    if (reply.type !== "pages") throw new Error(`${name} could not be read`);

    const { chunks } = chunked(reply.pages);

    expect(new Set(chunks.map((chunk) => chunk.page))).toEqual(new Set([1, 2]));
    for (const { content } of chunks) {
      expect(content).not.toContain("Northwind Outfitters customer help");
    }
    // Nothing but the footer is removed.
    const lines = reply.pages
      .flatMap(({ paragraphs }) => paragraphs.flat())
      .filter((line) => !line.startsWith("Northwind Outfitters customer help"));
    const all = chunks.map(({ content }) => content).join("\n");
    for (const line of lines) expect(all).toContain(line);
  });
});
