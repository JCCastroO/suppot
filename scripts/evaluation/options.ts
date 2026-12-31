// The options of `npm run eval`.

import { parseArgs } from "node:util";

export const usage = [
  "Usage:",
  "  npm run eval -- [--held-out] [--label <label>]",
  "  npm run eval -- --render <report.json>",
  "",
  "--held-out  asks the held-out questions, for one final check",
  "--label     ends the names of the report files: lower-case words joined by hyphens",
  "--render    writes the Markdown of a reviewed report again, and asks nothing",
].join("\n");

export type Command =
  | { kind: "run"; heldOut: boolean; label: string }
  | { kind: "render"; file: string };

/** Nothing when the arguments are not a use of the command. */
export function readOptions(args: string[]): Command | undefined {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        "held-out": { type: "boolean" },
        label: { type: "string" },
        render: { type: "string" },
      },
    }));
  } catch {
    // An unknown option, a missing value or an argument with no option.
    return undefined;
  }

  const { "held-out": heldOut = false, label, render } = values;
  if (render !== undefined) {
    const alone = !heldOut && label === undefined;
    return alone && render.endsWith(".json")
      ? { kind: "render", file: render }
      : undefined;
  }

  const named = label ?? (heldOut ? "held-out" : "questions");
  // It is part of a file name.
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(named)
    ? { kind: "run", heldOut, label: named }
    : undefined;
}
