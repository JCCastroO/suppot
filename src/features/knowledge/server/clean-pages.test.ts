import { describe, expect, it } from "vitest";

import { cleanPages } from "./clean-pages";

// Pages given as their lines, one paragraph each.
const pagesOf = (...pages: string[][]) =>
  pages.map((lines, index) => ({
    page: index + 1,
    paragraphs: lines.map((line) => [line]),
  }));

const clean = (...pages: string[][]) =>
  cleanPages(pagesOf(...pages)).map(({ paragraphs }) => paragraphs.flat());

// Five lines of their own, so that the line in the middle is in the body.
const body = (name: string) =>
  ["one", "two", "three", "four", "five"].map((n) => `${name} ${n}`);

describe("cleanPages", () => {
  it.each([
    ["first", 0],
    ["second", 1],
    ["second to last", 4],
    ["last", 5],
  ])("removes a repeated %s line, ignoring digits", (_, at) => {
    const pages = ["a", "b", "c"].map((name, index) =>
      body(name).toSpliced(at, 0, `Page ${index + 8} of 10`),
    );

    expect(clean(...pages)).toEqual(["a", "b", "c"].map(body));
  });

  it("removes a header and a footer of two lines each", () => {
    const page = (name: string) => [
      "Northwind",
      "Help",
      ...body(name),
      "Confidential",
      "7",
    ];

    expect(clean(page("a"), page("b"))).toEqual([body("a"), body("b")]);
  });

  it("keeps a repeated line in the body", () => {
    const page = (name: string) => body(name).toSpliced(2, 0, "Same line");

    expect(clean(page("a"), page("b"))).toEqual([page("a"), page("b")]);
  });

  it("keeps the body copy of a line that is also a footer", () => {
    const page = (name: string) => [
      ...body(name).toSpliced(2, 0, "Northwind"),
      "Northwind",
    ];

    expect(clean(page("a"), page("b"))).toEqual(
      ["a", "b"].map((name) => body(name).toSpliced(2, 0, "Northwind")),
    );
  });

  it("removes nothing from a one-page document", () => {
    const page = ["Total 1", "Total 2", "Total 3", "Total 4"];

    expect(clean(page)).toEqual([page]);
    expect(clean(page, [], [])).toEqual([page, [], []]);
  });

  it("needs more than half of the pages with text", () => {
    const pages = ["a", "b", "c", "d"].map(body);
    const half = pages.map((lines, i) => (i < 2 ? [...lines, "Draft"] : lines));
    const most = pages.map((lines, i) => (i < 3 ? [...lines, "Draft"] : lines));

    expect(clean(...half)).toEqual(half);
    expect(clean(...most)).toEqual(pages);
  });

  it("does not count pages without text", () => {
    const footed = [...body("a"), "Draft"];
    const other = [...body("b"), "Draft"];

    expect(clean(footed, [], other, [], [""], ["\0"])).toEqual([
      body("a"),
      [],
      body("b"),
      [],
      [],
      [],
    ]);
  });

  it("removes NUL characters, also before lines are compared", () => {
    expect(clean(["A\0B", "\0"])).toEqual([["AB"]]);
    expect(
      clean([...body("a"), "Foo\0ter"], [...body("b"), "Footer"]),
    ).toEqual([body("a"), body("b")]);
  });

  it("keeps the page numbers and drops empty paragraphs", () => {
    expect(
      cleanPages([{ page: 3, paragraphs: [["\0"], ["  a   b ", ""]] }]),
    ).toEqual([{ page: 3, paragraphs: [["a b"]] }]);
  });
});
