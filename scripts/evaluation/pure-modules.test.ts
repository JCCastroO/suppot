import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The evaluation code of this task must run with no database, key or setting,
// also through what it imports (ADR 0026). Type imports are erased.
describe("the pure modules", () => {
  const allowed = ["zod", "@/shared/lib/result", "./run-schema", "./metrics"];

  it.each(["run-schema.ts", "metrics.ts", "report.ts"])(
    "%s loads nothing that can reach outside",
    (file) => {
      const code = readFileSync(new URL(file, import.meta.url), "utf8");
      const loaded = [
        ...code.matchAll(
          /^(?:import|export)(?!\s+type\b)[^;]*?["']([^"']+)["'];/gm,
        ),
      ].map((match) => match[1]);

      expect(allowed).toEqual(expect.arrayContaining(loaded));
      expect(code).not.toMatch(/process\.|fetch\(|import\(/);
    },
  );

  it("loads the result type, which imports nothing", () => {
    const code = readFileSync(
      new URL("../../src/shared/lib/result.ts", import.meta.url),
      "utf8",
    );

    expect(code).not.toMatch(/^import/m);
  });
});
