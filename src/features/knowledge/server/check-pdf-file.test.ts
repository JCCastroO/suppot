import { describe, expect, it } from "vitest";

import { checkPdfFile } from "./check-pdf-file";

const tenMegabytes = 10_485_760;

function fileOf(size: number, start = "%PDF-"): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(Buffer.from(start, "latin1").subarray(0, size));
  return bytes;
}

const codeOf = (bytes: Uint8Array) => {
  const result = checkPdfFile(bytes);
  return result.ok ? "ok" : result.error.code;
};

describe("checkPdfFile", () => {
  it("accepts a file of exactly 10 MB", () => {
    expect(codeOf(fileOf(tenMegabytes))).toBe("ok");
  });

  it("rejects a larger file", () => {
    expect(codeOf(fileOf(tenMegabytes + 1))).toBe("DOCUMENT_TOO_LARGE");
  });

  it("checks the size before the signature", () => {
    expect(codeOf(fileOf(tenMegabytes + 1, "PK"))).toBe("DOCUMENT_TOO_LARGE");
  });

  it.each(["", "%PDF", "PK\u0003\u0004 report.pdf", " %PDF-1.7", "%pdf-1.7"])(
    "rejects a file that starts with %j",
    (start) => {
      expect(codeOf(Buffer.from(start, "latin1"))).toBe("NOT_A_PDF");
    },
  );

  it("accepts a Buffer that starts with the signature", () => {
    expect(codeOf(Buffer.from("%PDF-1.7"))).toBe("ok");
  });
});
