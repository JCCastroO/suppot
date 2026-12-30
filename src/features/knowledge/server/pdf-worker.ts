// The thread that parses one PDF, so that a failure of the parser cannot end or
// block the app (ADR 0014).
//
// Node runs this file and the files it imports without a build step in Vitest
// and tsx: only types that can be erased, relative imports with their
// extension, no "@/" alias, no "server-only" and no logger.

import { setImmediate as nextTurn } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";

import { libraryFailure, nameOf, type PdfReply } from "./pdf-reply.ts";

// The first reply counts.
const reply = (message: PdfReply) => parentPort?.postMessage(message);

// Warnings of PDF.js that mean that text was lost. Only the start is compared,
// because the rest can quote the document.
const damage = [
  ["Warning: Invalid stream:", "InvalidStream"],
  ['Warning: Filter "', "UnsupportedFilter"],
  ['Warning: Font "', "MissingFont"],
  // The font could not be read, and its text is dropped.
  ["Warning: loadFont - preEvaluateFont failed:", "MissingFont"],
  ["Warning: loadFont - translateFont failed:", "MissingFont"],
];

// Nothing is printed: a warning can quote the document.
function capture(message: unknown) {
  const kind = damage.find(([start]) => String(message).startsWith(start))?.[1];
  if (kind) reply({ type: "failed", code: "NOT_A_PDF", kind });
}

for (const method of ["log", "info", "warn", "error", "debug", "trace", "dir"] as const) {
  console[method] = capture;
}
// Our code awaits every promise, so a rejection that nothing handles is the
// library's.
process.on("unhandledRejection", (reason) => reply(libraryFailure(reason)));

async function main() {
  // Loaded after the console is replaced.
  const { readPdfPages } = await import("./read-pdf-pages.ts");
  const result = await readPdfPages(workerData as Uint8Array);
  // Pending rejections surface before a success is sent.
  await nextTurn();
  reply(result);
}

main().catch((error) => reply({ type: "bug", kind: nameOf(error) }));
