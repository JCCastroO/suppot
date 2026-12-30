import { getDocumentProxy } from "unpdf";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildPdf, type PageSpec } from "../../../../tests/support/build-pdf";

import { groupPdfLines } from "./group-pdf-lines";
import { readPdfPages } from "./read-pdf-pages";

// The reading code without its worker thread, where spies reach it.

vi.mock("./group-pdf-lines", { spy: true });

beforeEach(() => {
  // The parser warns here, where no worker captures it.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(groupPdfLines).mockClear();
});

afterEach(() => vi.restoreAllMocks());

const pagesWithText = (count: number) =>
  buildPdf(Array.from({ length: count }, () => ["text"]));

// The second page is listed but missing from the file.
function withMissingPage(): Uint8Array {
  const file = Buffer.from(buildPdf([["one"], ["two"]])).toString("latin1");
  return new Uint8Array(
    Buffer.from(file.replace("6 0 R] >>", "99 0 R] >>"), "latin1"),
  );
}

async function spyOnDestroy() {
  const probe = await getDocumentProxy(buildPdf([[]]));
  const prototype = Object.getPrototypeOf(
    probe.loadingTask,
  ) as typeof probe.loadingTask;
  await probe.loadingTask.destroy();

  return vi.spyOn(prototype, "destroy");
}

describe("readPdfPages", () => {
  it("reads 200 pages", async () => {
    const reply = await readPdfPages(pagesWithText(200));

    expect(reply).toMatchObject({ type: "pages" });
    expect(groupPdfLines).toHaveBeenCalledTimes(200);
  });

  it("rejects 201 pages without extracting text", async () => {
    expect(await readPdfPages(pagesWithText(201))).toEqual({
      type: "failed",
      code: "TOO_MANY_PAGES",
    });
    expect(groupPdfLines).not.toHaveBeenCalled();
  });

  it("reads no further once the text passes 2,000,000 characters", async () => {
    // Lines of 1 point, to stay inside the page: PDF.js drops the rest.
    const million: PageSpec = {
      content: `BT /F1 1 Tf 10 100 Td (${"a".repeat(500)}) Tj ET\n`.repeat(2000),
    };

    const reply = await readPdfPages(
      buildPdf([million, million, ["one more"], ["never read"]]),
    );

    expect(reply).toEqual({ type: "failed", code: "DOCUMENT_TOO_LARGE" });
    expect(groupPdfLines).toHaveBeenCalledTimes(2);
  });

  it("gives the event loop a turn between pages", async () => {
    let turns = 0;
    const seen: number[] = [];
    vi.mocked(groupPdfLines).mockImplementation(() => {
      seen.push(turns);
      setImmediate(() => turns++);
      return [];
    });

    await readPdfPages(pagesWithText(3));

    expect(seen).toEqual([0, 1, 2]);
  });

  it("throws an exception of our own code", async () => {
    const destroy = await spyOnDestroy();
    vi.mocked(groupPdfLines).mockImplementationOnce(() => {
      throw new TypeError("a bug");
    });

    await expect(readPdfPages(pagesWithText(1))).rejects.toThrow("a bug");
    expect(destroy).toHaveBeenCalled();
  });

  it.each([
    ["success", "pages", pagesWithText(1)],
    ["too many pages", "failed", pagesWithText(201)],
    ["a broken page", "failed", withMissingPage()],
  ])("releases the document after %s", async (_, type, pdf) => {
    const destroy = await spyOnDestroy();

    expect(await readPdfPages(pdf)).toMatchObject({ type });
    expect(destroy).toHaveBeenCalled();
  });

  it("keeps its outcome when releasing the document fails", async () => {
    const destroy = await spyOnDestroy();
    destroy.mockRejectedValueOnce(new Error("cannot release"));

    expect(await readPdfPages(pagesWithText(1))).toMatchObject({
      type: "pages",
    });
  });
});
