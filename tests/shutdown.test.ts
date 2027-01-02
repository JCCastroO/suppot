import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// How the app shuts down is left to Next.js (ADR 0029). The docker job of CI
// checks how the container stops (tests/image/check-image.mts).

const root = new URL("../", import.meta.url);

const files = spawnSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard"],
  { cwd: root, encoding: "utf8" },
)
  .stdout.split("\n")
  .filter(Boolean);

const filesWith = (paths: string[], pattern: RegExp) =>
  paths.filter((path) => pattern.test(readFileSync(new URL(path, root), "utf8")));

const appCode = files.filter(
  (path) =>
    (path.startsWith("src/") && !/\.test\.tsx?$/.test(path)) ||
    path === "next.config.ts",
);

describe("shutting down", () => {
  it("sets NEXT_MANUAL_SIG_HANDLE nowhere", () => {
    // The docs and these two tests name it.
    const others = files.filter(
      (path) =>
        !path.endsWith(".md") &&
        !["tests/dockerfile.test.ts", "tests/shutdown.test.ts"].includes(path),
    );

    expect(others).toContain("Dockerfile");
    expect(filesWith(others, /NEXT_MANUAL_SIG_HANDLE/)).toEqual([]);
  });

  // A deadline of its own would need a signal to start it and an exit to end it.
  it("has no signal handler and no exit in the app code", () => {
    expect(appCode).toContain("src/instrumentation.ts");
    expect(
      filesWith(appCode, /\bSIG(TERM|INT|HUP|QUIT|BREAK)\b|process\.exit\b/),
    ).toEqual([]);
  });

  // The end of the process closes the pool. Only scripts call closePool().
  it("does not call closePool() in the app code", () => {
    expect(filesWith(appCode, /\bclosePool\b/)).toEqual([
      "src/shared/db/client.ts",
    ]);
    expect(
      readFileSync(new URL("src/shared/db/client.ts", root), "utf8").match(
        /\bclosePool\b/g,
      ),
    ).toHaveLength(1);
  });
});
