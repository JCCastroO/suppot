// The files of a report: the JSON of the run data, which a person reviews, and
// the Markdown rendered from it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { err, ok, type Result } from "@/shared/lib/result";

import { renderReport } from "./report";
import { parseRun, toReportJson, type Run } from "./run-schema";

/**
 * Writes both files of a run in `folder`, named by the start of the run in UTC
 * and the label. A name that is taken gets a number: nothing is overwritten.
 */
export function saveReport(folder: string, run: Run, label: string) {
  mkdirSync(folder, { recursive: true });
  // A file name may not have a colon on Windows.
  const time = run.startedAt.slice(0, 19).replaceAll(":", "-");

  for (let copy = 1; ; copy += 1) {
    const suffix = copy === 1 ? "" : `-${copy}`;
    const base = join(folder, `${time}Z-${label}${suffix}`);
    const json = `${base}.json`;
    const markdown = `${base}.md`;
    if (existsSync(json) || existsSync(markdown)) continue;

    // "wx" fails on a file that is there.
    writeFileSync(json, toReportJson(run), { flag: "wx" });
    writeFileSync(markdown, renderReport(run), { flag: "wx" });
    return { json, markdown };
  }
}

/**
 * Renders the Markdown beside a JSON file again, and replaces that file only.
 * `file` must end in ".json".
 */
export function renderSavedReport(
  file: string,
): Result<string, "UNREADABLE" | "INVALID_RUN"> {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // The message of the error can quote the file.
    return err("UNREADABLE", "it cannot be read as JSON");
  }

  const run = parseRun(data);
  if (!run.ok) return run;

  const markdown = file.replace(/\.json$/, ".md");
  writeFileSync(markdown, renderReport(run.value));
  return ok(markdown);
}
