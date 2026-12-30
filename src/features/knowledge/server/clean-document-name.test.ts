import { describe, expect, it } from "vitest";

import { cleanDocumentName } from "./clean-document-name";

describe("cleanDocumentName", () => {
  it.each([
    ["refund-policy.pdf", "refund-policy.pdf"],
    ["Política de reembolso (v2).pdf", "Política de reembolso (v2).pdf"],
    ["/home/admin/manual.pdf", "manual.pdf"],
    ["C:\\Users\\admin\\manual.pdf", "manual.pdf"],
    ["../..\\a/b\\manual.pdf", "manual.pdf"],
    ["a\u0000b\tc\r\nd\u007fe\u009f.pdf", "abcde.pdf"],
  ])("cleans %j", (name, cleaned) => {
    expect(cleanDocumentName(name)).toBe(cleaned);
  });

  it.each(["", "folder/", "folder\\", "\u0000\u0001", ".", "a/..", ".\u0000."])(
    "replaces %j, which leaves no name, with document.pdf",
    (name) => {
      expect(cleanDocumentName(name)).toBe("document.pdf");
    },
  );

  it("keeps at most 255 characters", () => {
    expect(cleanDocumentName("a".repeat(255))).toBe("a".repeat(255));
    expect(cleanDocumentName("a".repeat(300))).toBe("a".repeat(255));
  });

  it("does not cut a character of two code units in two", () => {
    expect(cleanDocumentName("😀".repeat(300))).toBe("😀".repeat(255));
  });
});
