import { describe, expect, it } from "vitest";

import { groupPdfLines, type PdfTextItem } from "./group-pdf-lines";

// An upright item of 10 points whose baseline starts at (x, y).
function at(str: string, x: number, y: number, size = 10): PdfTextItem {
  return {
    str,
    transform: [size, 0, 0, size, x, y],
    width: str.length * size * 0.5,
    height: size,
  };
}

describe("groupPdfLines", () => {
  it("returns no paragraph for a page without text", () => {
    expect(groupPdfLines([])).toEqual([]);
    expect(groupPdfLines([at("  ", 0, 100), at("", 0, 50)])).toEqual([]);
  });

  it("joins items on about the same baseline", () => {
    const items = [at("Hel", 0, 100), at("lo", 15, 100), at("2", 25, 103, 7)];

    expect(groupPdfLines(items)).toEqual([["Hello2"]]);
  });

  it("puts a space where there is a horizontal gap", () => {
    const items = [at("Canada", 0, 100), at("USD 12.95", 200, 100)];

    expect(groupPdfLines(items)).toEqual([["Canada USD 12.95"]]);
  });

  it("collapses the spaces of blank items", () => {
    const items = [at("a", 0, 100), at(" ", 5, 100), at(" b", 30, 100)];

    expect(groupPdfLines(items)).toEqual([["a b"]]);
  });

  it("starts a paragraph at a gap larger than the line distance", () => {
    const items = [
      at("one", 0, 100),
      at("two", 0, 88),
      at("three", 0, 76),
      at("four", 0, 56),
      at("five", 0, 44),
    ];

    expect(groupPdfLines(items)).toEqual([
      ["one", "two", "three"],
      ["four", "five"],
    ]);
  });

  it("separates one-line paragraphs that are all equally far apart", () => {
    const items = [at("one", 0, 100), at("two", 0, 75), at("three", 0, 50)];

    expect(groupPdfLines(items)).toEqual([["one"], ["two"], ["three"]]);
  });

  it("keeps the lines of a paragraph with a line spacing of 1.5", () => {
    const items = [
      at("one", 0, 100),
      at("two", 0, 81.5),
      at("three", 0, 63),
      at("four", 0, 32),
      at("five", 0, 13.5),
    ];

    expect(groupPdfLines(items)).toEqual([
      ["one", "two", "three"],
      ["four", "five"],
    ]);
  });

  it("separates a heading from the text below it", () => {
    const items = [
      at("Heading", 0, 100, 20),
      at("one", 0, 77),
      at("two", 0, 62),
      at("three", 0, 47),
    ];

    expect(groupPdfLines(items)).toEqual([
      ["Heading"],
      ["one", "two", "three"],
    ]);
  });

  it("keeps the order of the content stream, so columns are not mixed", () => {
    const items = [
      at("left 1", 0, 100),
      at("left 2", 0, 88),
      at("right 1", 300, 100),
      at("right 2", 300, 88),
    ];

    expect(groupPdfLines(items)).toEqual([
      ["left 1", "left 2"],
      ["right 1", "right 2"],
    ]);
  });

  it("follows the direction of rotated text", () => {
    const rotated = (str: string, x: number, y: number): PdfTextItem => ({
      ...at(str, x, y),
      transform: [0, 10, -10, 0, x, y],
    });
    const items = [
      rotated("one", 100, 0),
      rotated("more", 100, 40),
      rotated("two", 112, 0),
    ];

    expect(groupPdfLines(items)).toEqual([["one more", "two"]]);
  });
});
