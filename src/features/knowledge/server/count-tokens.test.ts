import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { countTokens } from "./count-tokens";

describe("countTokens", () => {
  // "tiktoken is great!" is 6 tokens in cl100k_base, and the second text is 9
  // in cl100k_base and 8 in o200k_base.
  it("counts with cl100k_base", () => {
    expect(countTokens("tiktoken is great!")).toBe(6);
    expect(countTokens("お誕生日おめでとう")).toBe(9);
  });

  it("is in the only file of the feature that imports the tokenizer", () => {
    const folder = new URL("../", import.meta.url);
    const importers = readdirSync(folder, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => /\.tsx?$/.test(path) && !path.includes(".test."))
      .filter((path) =>
        /from "gpt-tokenizer/.test(readFileSync(new URL(path, folder), "utf8")),
      );

    expect(importers).toEqual(["server/count-tokens.ts"]);
    expect(
      readFileSync(new URL("count-tokens.ts", import.meta.url), "utf8"),
    ).toContain('from "gpt-tokenizer/encoding/cl100k_base"');
  });
});
