import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countTokens } from "gpt-tokenizer/encoding/cl100k_base";
import { extractText, getDocumentProxy } from "unpdf";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import packageJson from "../package.json";

import { runCommand } from "./support/command";

// The 200-page manual that measures an import against the request time limit
// (spec 07). Its text must stay as dense as a real manual, or the measurement
// says less than it seems to.

const folder = mkdtempSync(join(tmpdir(), "suppot-manual-"));
const first = join(folder, "first.pdf");
const second = join(folder, "second.pdf");

const generate = (args: string) =>
  runCommand(`npm run --silent manual:generate -- ${args}`);

let pages: string[];

beforeAll(async () => {
  for (const path of [first, second]) {
    const { succeeded, output } = await generate(`"${path}"`);
    expect(succeeded, output).toBe(true);
  }
  const document = await getDocumentProxy(new Uint8Array(readFileSync(first)));
  pages = (await extractText(document)).text;
}, 120_000);

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("the generated manual", () => {
  it("has 200 pages", () => {
    expect(pages).toHaveLength(200);
  });

  it("is dense on every page", () => {
    for (const text of pages) {
      expect(text.split(/\s+/).length).toBeGreaterThan(500);
      expect(text.length).toBeGreaterThan(3_000);
    }
  });

  it("holds the text of a large manual, within the limits of an upload", () => {
    const text = pages.join("\n");

    expect(countTokens(text)).toBeGreaterThan(150_000);
    expect(text.length).toBeLessThan(2_000_000);
    expect(statSync(first).size).toBeLessThan(10 * 1024 * 1024);
  });

  it("repeats no paragraph of text", () => {
    // What follows the running header, so that only the body is compared.
    const bodies = new Set(pages.map((text) => text.slice(100, 600)));

    expect(bodies.size).toBe(pages.length);
  });

  it("is the same on every run", () => {
    expect(readFileSync(second).equals(readFileSync(first))).toBe(true);
  });
});

describe("the script", () => {
  it("is npm run manual:generate", () => {
    expect(packageJson.scripts).toHaveProperty(
      "manual:generate",
      "tsx scripts/generate-manual.ts",
    );
  });

  it("asks for the file to write", async () => {
    const { succeeded, output } = await generate("");

    expect(succeeded).toBe(false);
    expect(output).toContain("Usage:");
    expect(existsSync(join(folder, "undefined"))).toBe(false);
  });
});
