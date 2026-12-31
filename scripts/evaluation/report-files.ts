// The files of a report: the JSON of the run data, which a person reviews, and
// the Markdown rendered from it.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { err, ok, type Result } from "@/shared/lib/result";

import { renderReport } from "./report";
import { parseRun, toReportJson, type Run } from "./run-schema";

/** Writes a new file. False when there is one already, which stays. */
function created(path: string, text: string): boolean {
  try {
    writeFileSync(path, text, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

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
    // No check before the write: another run could take the name in between.
    if (!created(json, toReportJson(run))) continue;
    if (created(markdown, renderReport(run))) return { json, markdown };
    // Both files have the same name, so this one goes too.
    rmSync(json);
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
    // An editor may save the reviewed file with a byte order mark.
    data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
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
