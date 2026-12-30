import { describe, expect, it } from "vitest";

import { passesRetrievalGate } from "./retrieval-gate";

const scored = (...similarities: number[]) =>
  similarities.map((similarity) => ({ similarity }));

describe("the retrieval gate", () => {
  it("fails without chunks", () => {
    expect(passesRetrievalGate([], 0)).toBe(false);
  });

  it("fails when the best match is below the minimum", () => {
    expect(passesRetrievalGate(scored(0.29, 0.1), 0.3)).toBe(false);
  });

  it("passes when the best match equals the minimum", () => {
    expect(passesRetrievalGate(scored(0.3), 0.3)).toBe(true);
  });

  it("compares only the best match, which is the first one", () => {
    expect(passesRetrievalGate(scored(0.8, 0.1), 0.3)).toBe(true);
    // A later chunk never opens the gate.
    expect(passesRetrievalGate(scored(0.2, 0.9), 0.3)).toBe(false);
  });
});
