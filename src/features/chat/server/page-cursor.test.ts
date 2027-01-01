import { describe, expect, it } from "vitest";

import { encodeCursor, pageSize, parseCursor } from "./page-cursor";

const id = "7d9f3c1a-2b4e-4f6a-8c0d-1e2f3a4b5c6d";

describe("the page cursor", () => {
  it("is for pages of 25 rows", () => {
    expect(pageSize).toBe(25);
  });

  it("keeps the time, to the millisecond, and the id", () => {
    const cursor = { createdAt: new Date("2026-03-04T05:06:07.089Z"), id };

    expect(encodeCursor(cursor)).toBe(`1772600767089_${id}`);
    expect(parseCursor(encodeCursor(cursor))).toStrictEqual(cursor);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["a number", 5],
    ["an array", ["a", "b"]],
    ["an array of one cursor", [`1_${id}`]],
    ["without an id", "1772600767089"],
    ["with a bad UUID", "1772600767089_not-a-uuid"],
    ["with text after the id", `1772600767089_${id}_x`],
    ["with a non-numeric time", `soon_${id}`],
    ["with an ISO date as the time", `0000-01-01T00:00:00Z_${id}`],
    ["with a negative time", `-1_${id}`],
    ["with an exponent", `1e20_${id}`],
    ["with an out-of-range time", `99999999999999_${id}`],
  ])("is nothing when it is %s", (_, cursor) => {
    expect(parseCursor(cursor)).toBeUndefined();
  });
});
