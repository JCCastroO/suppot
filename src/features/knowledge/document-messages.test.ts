import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { type ErrorCode, errorResponse } from "@/shared/lib/errors";

import { maxPdfBytes } from "./document-limits";
import { documentMessages } from "./document-messages";

// The table of issue #62, and DEMO_PAUSED of issue #103.
const uploadErrors: [keyof typeof documentMessages, number, string][] = [
  ["INVALID_INPUT", 400, "Choose a PDF file to upload."],
  ["NOT_A_PDF", 415, "This file isn't a PDF. Choose a PDF file."],
  [
    "DOCUMENT_TOO_LARGE",
    413,
    "This file is too large. The limit is 10 MB. Try splitting it.",
  ],
  [
    "TOO_MANY_PAGES",
    422,
    "The PDF has more than 200 pages. Try splitting it.",
  ],
  [
    "PDF_ENCRYPTED",
    422,
    "This PDF is password-protected. Remove the password and upload it again.",
  ],
  [
    "NO_TEXT_FOUND",
    422,
    "We couldn't read any text. The file may be a scan.",
  ],
  [
    "PROCESSING_BUSY",
    409,
    "Another document is being processed. Try again in a moment.",
  ],
  [
    "DOCUMENT_DELETED",
    409,
    "This document was deleted while it was processing. Upload it again if you still need it.",
  ],
  [
    "EMBEDDING_FAILED",
    502,
    "We couldn't process this document right now. Try again.",
  ],
  [
    "DEMO_PAUSED",
    503,
    "The monthly budget has been reached. Uploads are available again next month.",
  ],
  [
    "PROCESSING_TIMEOUT",
    504,
    "Processing took too long. Try again, or split the file.",
  ],
  ["INTERNAL_ERROR", 500, "Something went wrong. Try again."],
];

describe("the errors about a document", () => {
  it.each(uploadErrors)(
    "answers %s with %i and its message",
    async (code, status, message) => {
      expect(documentMessages[code]).toBe(message);

      const response = errorResponse({
        code: code satisfies ErrorCode,
        message: documentMessages[code],
      });

      expect(response.status).toBe(status);
      expect((await response.json()).error).toMatchObject({ code, message });
    },
  );

  it("has no message beyond the table and NOT_FOUND", () => {
    expect(Object.keys(documentMessages).sort()).toEqual(
      [...uploadErrors.map(([code]) => code), "NOT_FOUND"].sort(),
    );
  });
});

describe("the files a Client Component imports", () => {
  it.each(["document-messages.ts", "document-limits.ts"])(
    "%s imports only types",
    (name) => {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");

      // What is left of the file once its types are erased.
      const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ESNext,
          verbatimModuleSyntax: true,
        },
      });

      expect(outputText).not.toMatch(/\bimport\b|\brequire\b|\bfrom\s+["']/);
    },
  );

  it("include the limit of 10 MB", () => {
    expect(maxPdfBytes).toBe(10_485_760);
  });
});
