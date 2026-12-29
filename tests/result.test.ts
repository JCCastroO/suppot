import { describe, expect, it } from "vitest";

import { err, ok, type Result } from "@/shared/lib/result";

describe("Result", () => {
  it("wraps a value", () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
  });

  it("wraps an expected failure", () => {
    expect(err("NOT_FOUND", "No such document.")).toEqual({
      ok: false,
      error: { code: "NOT_FOUND", message: "No such document." },
    });
  });

  it("narrows on ok", () => {
    const read = (result: Result<number, "NOT_FOUND">): string =>
      result.ok ? result.value.toFixed(1) : result.error.code;

    expect(read(ok(1))).toBe("1.0");
    expect(read(err("NOT_FOUND", "Gone."))).toBe("NOT_FOUND");
  });
});
