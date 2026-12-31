// The version of the code that a run measured.

import { execFileSync } from "node:child_process";

/**
 * The commit of the repository at `root`, and whether it has uncommitted
 * changes. docs/eval/ is left out, or the report of one run would count as a
 * change of the next.
 */
export function gitState(root: string) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      // Nothing of git is printed. A failure ends the run before it starts.
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  const changes = git(
    "status",
    "--porcelain",
    // Also with a configuration that hides new files.
    "--untracked-files=normal",
    "--",
    ".",
    ":(exclude)docs/eval",
  );

  return {
    gitCommit: git("rev-parse", "HEAD"),
    uncommittedChanges: changes !== "",
  };
}
