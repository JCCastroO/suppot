import { describe, expect, it } from "vitest";

import { demoDocumentNames, holdsDemoDocuments } from "./demo-documents";

const ready = demoDocumentNames.map((name) => ({ name, status: "ready" }));
const [first, ...rest] = ready;

describe("holdsDemoDocuments", () => {
  it("accepts the four demo documents, each ready, in any order", () => {
    expect(ready).toHaveLength(4);
    expect(holdsDemoDocuments(ready.toReversed())).toBe(true);
  });

  it.each([
    ["no document", []],
    ["a missing document", rest],
    ["a fifth document", [...ready, { name: "other.pdf", status: "ready" }]],
    ["a document twice", [...ready, first]],
    ["one twice in place of another", [...rest, rest[0]]],
    ["another name", [...rest, { name: "other.pdf", status: "ready" }]],
    ["a failed document", [...rest, { ...first, status: "failed" }]],
    ["one still processing", [...rest, { ...first, status: "processing" }]],
  ])("refuses %s", (_, documents) => {
    expect(holdsDemoDocuments(documents)).toBe(false);
  });
});
