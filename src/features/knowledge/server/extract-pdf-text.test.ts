import { readdirSync, readFileSync } from "node:fs";
import { getDocumentProxy } from "unpdf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildPdf, type PageSpec } from "../../../../tests/support/build-pdf";
import { readPdfPages } from "../../../../tests/support/pdf-pages";

import { extractPdfText, type PdfPage } from "./extract-pdf-text";
import { groupPdfLines } from "./group-pdf-lines";

// The encrypted files of tests/support/pdf were made from
// buildPdf([["Only a password opens this text."]]) with qpdf 12.2.0 (the
// package of alpine:3.22):
//   qpdf --encrypt user owner 256 -- plain.pdf password-protected.pdf
//   qpdf --encrypt "" owner 256 --print=none --modify=none --extract=n \
//     -- plain.pdf restricted.pdf

vi.mock("./group-pdf-lines", { spy: true });

const root = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root));

const extract = (bytes: Uint8Array, signal = new AbortController().signal) =>
  extractPdfText(bytes, signal);

async function pagesOf(bytes: Uint8Array): Promise<PdfPage[]> {
  const result = await extract(bytes);
  if (!result.ok) throw new Error(`Failed with ${result.error.code}`);
  return result.value;
}

async function codeOf(bytes: Uint8Array, signal?: AbortSignal) {
  const result = await extract(bytes, signal);
  return result.ok ? "ok" : result.error.code;
}

// The signature followed by nothing a parser can use.
const corrupt = Buffer.from("%PDF-1.7 MARKERSECRET garbage garbage");

// The second page is listed but missing from the file.
function withMissingPage(): Uint8Array {
  const file = Buffer.from(buildPdf([["one"], ["two"]])).toString("latin1");
  return Buffer.from(file.replace("6 0 R] >>", "99 0 R] >>"), "latin1");
}

// A page whose content refers to an object that is not what it should be.
const brokenContent: PageSpec = { content: "/Missing Do" };

// The log goes to process.stdout.
let output: string;

beforeEach(() => {
  output = "";
  const write = (chunk: unknown) => {
    output += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(write);
  vi.spyOn(process.stderr, "write").mockImplementation(write);
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => {
      output += args.join(" ");
    });
  }
  vi.mocked(groupPdfLines).mockClear();
});

afterEach(() => vi.restoreAllMocks());

const logged = () =>
  output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("extraction", () => {
  it("returns every page numbered from 1, keeping pages without text", async () => {
    const pdf = buildPdf([["First line", "Second line", "", "New"], [], ["Last"]]);

    expect(await pagesOf(pdf)).toEqual([
      { page: 1, paragraphs: [["First line", "Second line"], ["New"]] },
      { page: 2, paragraphs: [] },
      { page: 3, paragraphs: [["Last"]] },
    ]);
  });

  it.each([
    ["DOCUMENT_TOO_LARGE", new Uint8Array(10_485_761)],
    ["NOT_A_PDF", Buffer.from("PK this is report.pdf")],
  ])("fails with %s before parsing", async (code, bytes) => {
    expect(await codeOf(bytes)).toBe(code);
    // Nothing was logged, so the parser never ran.
    expect(output).toBe("");
  });

  it("does not reject a file of exactly 10 MB for its size", async () => {
    const pdf = new Uint8Array(10_485_760).fill(0x20);
    pdf.set(buildPdf([["padded"]]));

    expect(await codeOf(pdf)).not.toBe("DOCUMENT_TOO_LARGE");
  });

  it("fails with NOT_A_PDF for a file that cannot be parsed", async () => {
    await expect(codeOf(corrupt)).resolves.toBe("NOT_A_PDF");
  });

  it.each([
    ["is missing", withMissingPage()],
    ["has broken content", buildPdf([["one"], brokenContent])],
  ])("fails the whole document when a page %s", async (_, pdf) => {
    expect(await codeOf(pdf)).toBe("NOT_A_PDF");
  });

  it("logs the kind of the exception and never its message", async () => {
    await extract(corrupt);

    expect(logged()).toEqual([
      expect.objectContaining({
        kind: "InvalidPDFException",
        msg: "PDF could not be read",
      }),
    ]);
    expect(output).not.toContain("Invalid PDF structure");
  });

  it("does not convert an exception of our own code", async () => {
    vi.mocked(groupPdfLines).mockImplementationOnce(() => {
      throw new TypeError("a bug");
    });

    await expect(extract(buildPdf([["text"]]))).rejects.toThrow("a bug");
  });
});

describe("limits", () => {
  const blankPages = (count: number) =>
    buildPdf(Array.from({ length: count }, () => ["text"]));

  it("accepts 200 pages", async () => {
    expect(await pagesOf(blankPages(200))).toHaveLength(200);
  });

  it("rejects 201 pages without extracting text", async () => {
    expect(await codeOf(blankPages(201))).toBe("TOO_MANY_PAGES");
    expect(groupPdfLines).not.toHaveBeenCalled();
  });

  // A page of `length` characters. PDF.js drops what falls outside a page, so
  // the lines are of 1 point and stay inside it.
  function pageOf(length: number): PageSpec {
    const lines = Array.from({ length: Math.ceil(length / 500) }, (_, index) => {
      const text = "a".repeat(Math.min(500, length - index * 500));
      return `BT /F1 1 Tf 10 ${10 + (index % 700)} Td (${text}) Tj ET\n`;
    });
    return { content: lines.join("") };
  }

  it("accepts 2,000,000 characters", async () => {
    const pages = await pagesOf(buildPdf([pageOf(1e6), pageOf(1e6)]));
    const text = pages.flatMap((page) => page.paragraphs.flat()).join("");

    expect(text).toHaveLength(2_000_000);
  });

  it("stops when the text passes 2,000,000 characters", async () => {
    const pdf = buildPdf([pageOf(1e6), pageOf(1e6 + 1), ["never read"]]);

    expect(await codeOf(pdf)).toBe("DOCUMENT_TOO_LARGE");
    expect(groupPdfLines).toHaveBeenCalledTimes(1);
  });
});

describe("deadline", () => {
  it("stops with PROCESSING_TIMEOUT when already aborted", async () => {
    const code = await codeOf(buildPdf([["text"]]), AbortSignal.abort());

    expect(code).toBe("PROCESSING_TIMEOUT");
    expect(groupPdfLines).not.toHaveBeenCalled();
  });

  it("gives the event loop a turn between pages and then stops", async () => {
    const controller = new AbortController();
    vi.mocked(groupPdfLines).mockImplementationOnce(() => {
      // Runs only if extraction yields before the next page.
      setImmediate(() => controller.abort());
      return [];
    });

    const code = await codeOf(
      buildPdf([["one"], ["two"], ["three"]]),
      controller.signal,
    );

    expect(code).toBe("PROCESSING_TIMEOUT");
    expect(groupPdfLines).toHaveBeenCalledTimes(1);
  });

  it("stops when aborted during the last page", async () => {
    const controller = new AbortController();
    vi.mocked(groupPdfLines).mockImplementationOnce(() => {
      controller.abort();
      return [];
    });

    const code = await codeOf(buildPdf([["one"]]), controller.signal);

    expect(code).toBe("PROCESSING_TIMEOUT");
  });
});

describe("encryption", () => {
  it("fails with PDF_ENCRYPTED when a password is needed", async () => {
    const pdf = read("tests/support/pdf/password-protected.pdf");

    expect(await codeOf(pdf)).toBe("PDF_ENCRYPTED");
    expect(logged()[0]).toMatchObject({ kind: "PasswordException" });
  });

  it("accepts a PDF that opens without a password but is restricted", async () => {
    const pages = await pagesOf(read("tests/support/pdf/restricted.pdf"));

    expect(pages[0].paragraphs).toEqual([["Only a password opens this text."]]);
  });
});

describe("memory", () => {
  it.each([
    ["a Uint8Array", new Uint8Array(buildPdf([["kept"]]))],
    ["a Buffer", Buffer.from(buildPdf([["kept"]]))],
  ])("leaves the bytes of %s readable", async (_, bytes) => {
    const before = Buffer.from(bytes).toString("latin1");

    expect(await pagesOf(bytes)).toHaveLength(1);
    expect(Buffer.from(bytes).toString("latin1")).toBe(before);
  });

  it.each([
    ["success", "ok", buildPdf([["text"]])],
    ["too many pages", "TOO_MANY_PAGES", buildPdf(Array(201).fill([]))],
    ["a broken page", "NOT_A_PDF", withMissingPage()],
    ["a file that does not open", "NOT_A_PDF", corrupt],
  ])("releases the parser after %s", async (_, code, pdf) => {
    const probe = await getDocumentProxy(buildPdf([[]]));
    const prototype = Object.getPrototypeOf(
      probe.loadingTask,
    ) as typeof probe.loadingTask;
    await probe.loadingTask.destroy();
    const destroy = vi.spyOn(prototype, "destroy");

    expect(await codeOf(pdf)).toBe(code);
    expect(destroy).toHaveBeenCalled();
  });
});

describe("process output", () => {
  // PDF.js quotes an unknown operator in a warning.
  const warns = buildPdf([
    { content: "BT /F1 12 Tf 72 700 Td (MARKERSECRET) Tj ET zzMARKERSECRET" },
  ]);

  it("would hold document text if the parser could warn", async () => {
    const document = await getDocumentProxy(new Uint8Array(warns), {
      verbosity: 1,
    });
    await (await document.getPage(1)).getTextContent();
    await document.loadingTask.destroy();

    expect(output).toContain("MARKERSECRET");
  });

  it("holds no document text", async () => {
    expect((await pagesOf(warns))[0].paragraphs).toEqual([["MARKERSECRET"]]);
    await extract(corrupt);
    await extract(buildPdf([["MARKERSECRET"], brokenContent]));

    expect(output).not.toContain("MARKERSECRET");
    // Only our own log lines.
    expect(logged().map((line) => line.msg)).toEqual([
      "PDF could not be read",
      "PDF could not be read",
    ]);
  });
});

describe("demo documents", () => {
  const sentences: [string, number, string][] = [
    ["refund-policy.pdf", 1, "You have 30 days from the day your order is delivered to ask for a refund."],
    ["refund-policy.pdf", 2, "Shoes and boots must be unworn"],
    ["shipping-policy.pdf", 1, "We do not deliver to countries that are not listed in this table."],
    ["shipping-policy.pdf", 2, "You can change the delivery address within 1 hour of placing the order"],
    ["warranty-policy.pdf", 1, "The warranty covers faults that come from how the product was made."],
    ["warranty-policy.pdf", 2, "issue a refund of the price you paid."],
    ["account-help.pdf", 1, "Select Sign in, then Forgot password."],
    ["account-help.pdf", 2, "open Account settings and select Delete account."],
  ];

  it.each(sentences)("reads page %#: %s page %i", async (name, page, sentence) => {
    const pages = await pagesOf(read(`fixtures/${name}`));

    expect(pages).toHaveLength(2);
    expect(pages[page - 1].paragraphs.flat().join(" ")).toContain(sentence);
  });

  it.each([...new Set(sentences.map(([name]) => name))])(
    "reads the lines of %s in the order of the file",
    async (name) => {
      const pages = await pagesOf(read(`fixtures/${name}`));

      expect(pages.map((page) => page.paragraphs.flat())).toEqual(
        readPdfPages(new URL(`fixtures/${name}`, root)),
      );
    },
  );

  it("keeps each label of a table row next to its values", async () => {
    const [first] = await pagesOf(read("fixtures/shipping-policy.pdf"));

    expect(first.paragraphs.flat()).toEqual(
      expect.arrayContaining([
        "Region Standard delivery Express delivery Standard cost",
        "Contiguous United States 3 to 5 days 1 to 2 days USD 6.95",
        "Alaska and Hawaii 6 to 9 days 2 to 3 days USD 14.95",
        "Canada 5 to 8 days 2 to 4 days USD 12.95",
        "United Kingdom 7 to 10 days Not available USD 18.95",
        "European Union 8 to 12 days Not available USD 19.95",
      ]),
    );
  });

  it("separates headings from their paragraphs", async () => {
    const [first] = await pagesOf(read("fixtures/refund-policy.pdf"));

    expect(first.paragraphs).toContainEqual(["Time limit"]);
    expect(first.paragraphs).toContainEqual([
      "You have 30 days from the day your order is delivered to ask for a refund. The day of",
      "delivery is shown in your order history. Requests made after those 30 days are not",
      "accepted, but a faulty product may still be covered by our warranty.",
    ]);
  });
});

it("is the only file of the feature that imports unpdf", () => {
  const feature = new URL("../", import.meta.url);
  const importing = readdirSync(feature, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
    .filter((path) =>
      /["']unpdf(\/[\w-]+)?["']/.test(
        readFileSync(new URL(path.replaceAll("\\", "/"), feature), "utf8"),
      ),
    );

  expect(importing.map((path) => path.replaceAll("\\", "/"))).toEqual([
    "server/extract-pdf-text.ts",
  ]);
});
