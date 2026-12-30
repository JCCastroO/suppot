import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker, type WorkerOptions } from "node:worker_threads";
import ts from "typescript";
import { getDocumentProxy } from "unpdf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildPdf, type PageSpec } from "../../../../tests/support/build-pdf";
import { readPdfPages } from "../../../../tests/support/pdf-pages";

import {
  extractPdfText,
  type PdfPage,
  type StartPdfWorker,
} from "./extract-pdf-text";

// Extraction with real worker threads. read-pdf-pages.test.ts tests the reading
// code itself.
//
// The encrypted files of tests/support/pdf were made from
// buildPdf([["Only a password opens this text."]]) with qpdf 12.2.0 (the
// package of alpine:3.22):
//   qpdf --encrypt user owner 256 -- plain.pdf password-protected.pdf
//   qpdf --encrypt "" owner 256 --print=none --modify=none --extract=n \
//     -- plain.pdf restricted.pdf

const root = new URL("../../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root));

const extract = (
  bytes: Uint8Array,
  signal = new AbortController().signal,
  startWorker?: StartPdfWorker,
) => extractPdfText(bytes, signal, startWorker);

async function pagesOf(bytes: Uint8Array): Promise<PdfPage[]> {
  const result = await extract(bytes);
  if (!result.ok) throw new Error(`Failed with ${result.error.code}`);
  return result.value;
}

async function codeOf(
  bytes: Uint8Array,
  signal?: AbortSignal,
  startWorker?: StartPdfWorker,
) {
  const result = await extract(bytes, signal, startWorker);
  return result.ok ? "ok" : result.error.code;
}

const onePage = () => buildPdf([["text"]]);

// The production worker, or a stand-in that runs `code`.
function workers(code?: string) {
  const started: Worker[] = [];
  const options: WorkerOptions[] = [];
  const start: StartPdfWorker = (given) => {
    const worker =
      code === undefined
        ? new Worker(new URL("./pdf-worker.ts", import.meta.url), given)
        : new Worker(code, { ...given, eval: true });
    started.push(worker);
    options.push(given);
    return worker;
  };

  return { start, started, options };
}

// A thread that has exited has no id.
const running = (started: Worker[]) =>
  started.filter((worker) => worker.threadId !== -1);

// The signature followed by nothing a parser can use.
const corrupt = Buffer.from("%PDF-1.7 MARKERSECRET garbage garbage");

// The second page is listed but missing from the file.
function withMissingPage(): Uint8Array {
  const file = Buffer.from(buildPdf([["one"], ["two"]])).toString("latin1");
  return Buffer.from(file.replace("6 0 R] >>", "99 0 R] >>"), "latin1");
}

// PDF.js fails cleanly on this file, and also leaves a rejection unhandled.
function leavesRejection(): Uint8Array {
  const file = Buffer.from(buildPdf([["one"], ["two"]]))
    .toString("latin1")
    .replace("[4 0 R 6 0 R]", "[4 ! R 6 0 R]")
    .replace("6 0 obj", "6 0Dobj");
  return Buffer.from(file, "latin1");
}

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
    const { start, started } = workers();

    expect(await codeOf(bytes, undefined, start)).toBe(code);
    expect(started).toEqual([]);
  });

  it("does not reject a file of exactly 10 MB for its size", async () => {
    const pdf = new Uint8Array(10_485_760).fill(0x20);
    pdf.set(onePage());

    expect(await codeOf(pdf)).not.toBe("DOCUMENT_TOO_LARGE");
  });

  it("fails with NOT_A_PDF for a file that cannot be parsed", async () => {
    await expect(codeOf(corrupt)).resolves.toBe("NOT_A_PDF");
  });

  it("fails the whole document when a page is missing", async () => {
    expect(await codeOf(withMissingPage())).toBe("NOT_A_PDF");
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
});

describe("damage that the parser signals", () => {
  const secret: PageSpec = ["MARKERSECRET"];
  const shows = "BT /F1 12 Tf 72 700 Td (MARKERSECRET) Tj ET";
  const unreadableFont = (font: string) => buildPdf([secret], { font });

  it.each([
    [
      "a content stream that does not decompress",
      "InvalidStream",
      buildPdf([secret, { content: "MARKERSECRET", filter: "FlateDecode" }]),
    ],
    [
      "an unsupported filter",
      "UnsupportedFilter",
      buildPdf([
        secret,
        { content: shows, filter: "MARKERSECRET" as "FlateDecode" },
      ]),
    ],
    [
      "a font that the page does not define",
      "MissingFont",
      buildPdf([secret, { content: shows.replace("F1", "MARKERSECRET") }]),
    ],
    [
      "a font without a subtype",
      "MissingFont",
      unreadableFont("<< /Type /Font /BaseFont /MARKERSECRET >>"),
    ],
    [
      "a font with an unknown character map",
      "MissingFont",
      unreadableFont(
        "<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /MARKERSECRET /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /FontDescriptor << /Type /FontDescriptor /FontName /X /Flags 4 >> >>] >>",
      ),
    ],
  ])("fails the document for %s", async (_, kind, pdf) => {
    expect(await codeOf(pdf)).toBe("NOT_A_PDF");

    expect(logged()).toEqual([expect.objectContaining({ kind })]);
    expect(output).not.toContain("MARKERSECRET");
  });
});

describe("a rejection that the parser leaves unhandled", () => {
  const run = (script: string, ...flags: string[]) =>
    spawnSync(process.execPath, [...flags, "-e", script], {
      cwd: fileURLToPath(root),
      input: Buffer.from(leavesRejection()),
      encoding: "utf8",
    });

  // Without this control, the next test could pass on a harmless file.
  it("ends a process that parses the file itself", () => {
    const { status, stderr } = run(`
      const bytes = new Uint8Array(require("node:fs").readFileSync(0));
      import("unpdf").then(async ({ getDocumentProxy }) => {
        const document = await getDocumentProxy(bytes, { verbosity: 0 });
        await (await document.getPage(1)).getTextContent();
      }).catch(() => {});
    `);

    expect(status).not.toBe(0);
    expect(stderr).toContain("Exception");
  });

  it("does not end the process that extracts the file, or print it", () => {
    const { status, stdout, stderr } = run(
      `
      const bytes = require("node:fs").readFileSync(0);
      const { extractPdfText } = require("./src/features/knowledge/server/extract-pdf-text.ts");
      extractPdfText(bytes, new AbortController().signal).then((result) => {
        setTimeout(() => console.log("survived", result.error.code), 200);
      });
    `,
      "--conditions=react-server",
      "--import=tsx",
    );

    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    const [log, last] = stdout.trim().split("\n");
    expect(JSON.parse(log)).toEqual(
      expect.objectContaining({ msg: "PDF could not be read" }),
    );
    expect(log).not.toMatch(/bad XRef|End of file|stack/i);
    expect(last).toBe("survived NOT_A_PDF");
  });
});

describe("limits", () => {
  // Lines of 1 point, to stay inside the page: PDF.js drops the rest.
  function pageOf(length: number): PageSpec {
    const lines = Array.from({ length: Math.ceil(length / 500) }, (_, index) => {
      const text = "a".repeat(Math.min(500, length - index * 500));
      return `BT /F1 1 Tf 10 ${10 + (index % 700)} Td (${text}) Tj ET\n`;
    });
    return { content: lines.join("") };
  }

  it("accepts 200 pages and rejects 201", async () => {
    const pages = (count: number) =>
      buildPdf(Array.from({ length: count }, () => ["text"]));

    expect(await pagesOf(pages(200))).toHaveLength(200);
    expect(await codeOf(pages(201))).toBe("TOO_MANY_PAGES");
  });

  it("accepts 2,000,000 characters within the heap limit", async () => {
    const pages = await pagesOf(buildPdf([pageOf(1e6), pageOf(1e6)]));
    const text = pages.flatMap((page) => page.paragraphs.flat()).join("");

    expect(text).toHaveLength(2_000_000);
  });

  it("stops when the text passes 2,000,000 characters", async () => {
    const pdf = buildPdf([pageOf(1e6), pageOf(1e6 + 1)]);

    expect(await codeOf(pdf)).toBe("DOCUMENT_TOO_LARGE");
  });

  it("starts the worker with a heap of 256 MB", async () => {
    const { start, options } = workers();

    await extract(onePage(), undefined, start);

    expect(options[0].resourceLimits).toEqual({ maxOldGenerationSizeMb: 256 });
  });

  it(
    "fails with DOCUMENT_TOO_LARGE when the worker runs out of memory",
    { timeout: 30_000 },
    async () => {
      const { start, started } = workers(
        "const kept = []; for (;;) kept.push(new Array(100_000).fill(1.5));",
      );

      expect(await codeOf(onePage(), undefined, start)).toBe(
        "DOCUMENT_TOO_LARGE",
      );
      expect(running(started)).toEqual([]);
    },
  );
});

describe("deadline", () => {
  it("starts no worker when already aborted", async () => {
    const { start, started } = workers();

    const code = await codeOf(onePage(), AbortSignal.abort(), start);

    expect(code).toBe("PROCESSING_TIMEOUT");
    expect(started).toEqual([]);
  });

  it("stops a worker that is busy, and the app keeps running", async () => {
    const { start, started } = workers("for (;;) {}");

    // The timer fires because the loop is not on this thread.
    const code = await codeOf(onePage(), AbortSignal.timeout(200), start);

    expect(code).toBe("PROCESSING_TIMEOUT");
    expect(running(started)).toEqual([]);
  });

  it("stops a real extraction", async () => {
    const controller = new AbortController();
    const { start, started } = workers();
    const reading = codeOf(onePage(), controller.signal, start);
    controller.abort();

    expect(await reading).toBe("PROCESSING_TIMEOUT");
    expect(running(started)).toEqual([]);
  });
});

describe("faults that are not the document's", () => {
  it.each([
    ["exits without a result", "process.exit(0)", "WorkerExit"],
    ["throws", "throw new TypeError('MARKERSECRET')", "TypeError"],
    [
      "reports a bug of ours",
      "require('node:worker_threads').parentPort.postMessage({ type: 'bug', kind: 'RangeError' })",
      "RangeError",
    ],
  ])("throws when the worker %s", async (_, code, kind) => {
    const { start, started } = workers(code);

    const error = await extract(onePage(), undefined, start).catch(
      (thrown: Error) => thrown,
    );

    expect(error).toEqual(new Error(`PDF worker failed: ${kind}`));
    expect((error as Error).cause).toBeUndefined();
    expect(output).not.toContain("MARKERSECRET");
    expect(running(started)).toEqual([]);
  });

  it("throws when the worker cannot load", async () => {
    const start: StartPdfWorker = (options) =>
      new Worker(new URL("./MARKERSECRET.ts", import.meta.url), options);

    await expect(extract(onePage(), undefined, start)).rejects.toThrow(
      /^PDF worker failed: ERR_MODULE_NOT_FOUND$|^PDF worker failed: MODULE_NOT_FOUND$/,
    );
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
    // A small Buffer is a view of a pool that other buffers use.
    ["a pooled Buffer", Buffer.from(Buffer.from(buildPdf([["kept"]])).toString("latin1"), "latin1")],
  ])("leaves the bytes of %s readable", async (_, bytes) => {
    const before = Buffer.from(bytes).toString("latin1");

    expect(await pagesOf(bytes)).toHaveLength(1);
    expect(Buffer.from(bytes).toString("latin1")).toBe(before);
  });

  it.each([
    ["success", "ok", buildPdf([["text"]])],
    ["a broken page", "NOT_A_PDF", withMissingPage()],
    ["a file that does not open", "NOT_A_PDF", corrupt],
  ])("ends the thread after %s", async (_, code, pdf) => {
    const { start, started } = workers();

    expect(await codeOf(pdf, undefined, start)).toBe(code);
    expect(started).toHaveLength(1);
    expect(running(started)).toEqual([]);
  });
});

describe("process output", () => {
  // PDF.js quotes an unknown operator in a warning.
  const warns = buildPdf([
    { content: "BT /F1 12 Tf 72 700 Td (MARKERSECRET) Tj ET zzMARKERSECRET" },
  ]);

  it("would hold document text if the parser could print", async () => {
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

    expect(output).not.toContain("MARKERSECRET");
    // Only our own log line.
    expect(logged().map((line) => line.msg)).toEqual(["PDF could not be read"]);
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

describe("files of the feature", () => {
  const server = new URL("./", import.meta.url);
  const importsOf = (file: string) =>
    ts
      .preProcessFile(readFileSync(new URL(file, server), "utf8"), true, true)
      .importedFiles.map(({ fileName }) => fileName);

  // The worker's entry and every file of the feature it reaches.
  const workerFiles = ["pdf-worker.ts"];
  for (const file of workerFiles) {
    for (const name of importsOf(file)) {
      const local = name.slice(2);
      if (name.startsWith("./") && !workerFiles.includes(local)) {
        workerFiles.push(local);
      }
    }
  }

  it("lets Node load the worker's files without a build step", () => {
    for (const name of workerFiles.flatMap(importsOf)) {
      expect(name).toMatch(/^(node:.+|unpdf|\.\/[\w-]+\.ts)$/);
    }
  });

  it("copies every file of the worker into the standalone output", () => {
    const config = read("next.config.ts").toString();
    const listed = [...config.matchAll(/knowledge\/server\/([\w-]+\.ts)"/g)];

    expect(listed.map((match) => match[1]).sort()).toEqual(
      [...workerFiles].sort(),
    );
    expect(config).toContain('"./node_modules/unpdf/**/*"');
  });

  it("imports unpdf in one file only", () => {
    const feature = new URL("../", import.meta.url);
    const importing = readdirSync(feature, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .filter((path) =>
        /["']unpdf(\/[\w-]+)?["']/.test(
          readFileSync(new URL(path, feature), "utf8"),
        ),
      );

    expect(importing).toEqual(["server/read-pdf-pages.ts"]);
  });
});
