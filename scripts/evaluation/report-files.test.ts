import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { renderSavedReport, saveReport } from "./report-files";
import { answerable, run } from "./run-fixtures";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "suppot-report-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(path, "utf8");

describe("the files of a report", () => {
  const data = run(answerable("a"));

  it("names both files by date, time and label", () => {
    const saved = saveReport(join(folder, "docs/eval"), data, "baseline");

    expect(basename(saved.json)).toBe("2026-12-31T10-00-00Z-baseline.json");
    expect(basename(saved.markdown)).toBe("2026-12-31T10-00-00Z-baseline.md");
    expect(JSON.parse(read(saved.json))).toEqual(data);
    expect(read(saved.markdown)).toMatch(/^# Evaluation report\n/);
  });

  it("never overwrites a report", () => {
    const first = saveReport(folder, data, "a");
    writeFileSync(first.json, "reviewed");
    // A Markdown file alone also takes its name.
    writeFileSync(join(folder, "2026-12-31T10-00-00Z-a-2.md"), "kept");

    const second = saveReport(folder, data, "a");

    expect(basename(second.json)).toBe("2026-12-31T10-00-00Z-a-3.json");
    expect(read(first.json)).toBe("reviewed");
    expect(read(join(folder, "2026-12-31T10-00-00Z-a-2.md"))).toBe("kept");
    expect(readdirSync(folder)).toHaveLength(5);
  });

  it("renders the Markdown of a reviewed file again, and only that", () => {
    const saved = saveReport(folder, data, "a");
    const other = saveReport(folder, data, "b");
    const reviewed = read(saved.json).replace(
      '"verdict": null',
      '"verdict": "correct"',
    );
    writeFileSync(saved.json, reviewed);
    const untouched = read(other.markdown);

    const rendered = renderSavedReport(saved.json);

    expect(rendered).toEqual({ ok: true, value: saved.markdown });
    expect(read(saved.markdown)).toContain("- Correct answers: 1 of 1");
    expect(read(saved.json)).toBe(reviewed);
    expect(read(other.markdown)).toBe(untouched);
    expect(readdirSync(folder)).toHaveLength(4);
  });

  it("renders a file that starts with a byte order mark", () => {
    const saved = saveReport(folder, data, "a");
    writeFileSync(saved.json, `\uFEFF${read(saved.json)}`);

    expect(renderSavedReport(saved.json).ok).toBe(true);
  });

  it.each([
    ["is missing", undefined, "UNREADABLE"],
    ["is not JSON", "{", "UNREADABLE"],
    ["is not a run", "{}", "INVALID_RUN"],
  ])("writes nothing when the file %s", (_, text, code) => {
    const file = join(folder, "a.json");
    if (text !== undefined) writeFileSync(file, text);

    expect(renderSavedReport(file)).toMatchObject({
      ok: false,
      error: { code },
    });
    expect(readdirSync(folder)).toHaveLength(text === undefined ? 0 : 1);
  });
});
