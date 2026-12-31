import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitState } from "./git-state";

let root: string;

const git = (...args: string[]) =>
  execFileSync(
    "git",
    [
      "-C",
      root,
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      // No warning about line endings.
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { encoding: "utf8" },
  ).trim();

const write = (path: string, text: string) =>
  writeFileSync(join(root, path), text);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "suppot-git-"));
  git("init", "--quiet");
  mkdirSync(join(root, "docs/eval"), { recursive: true });
  write("code.ts", "first\n");
  write("docs/eval/README.md", "steps\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("the git state of a run", () => {
  it("names the commit of a clean repository", () => {
    expect(gitState(root)).toEqual({
      gitCommit: git("rev-parse", "HEAD"),
      uncommittedChanges: false,
    });
  });

  it("leaves docs/eval/ out", () => {
    write("docs/eval/report.json", "{}\n");
    write("docs/eval/README.md", "other steps\n");

    expect(gitState(root).uncommittedChanges).toBe(false);
  });

  it.each(["code.ts", "new.ts", "docs/new.md"])(
    "sees a change of %s",
    (path) => {
      write(path, "changed\n");

      expect(gitState(root).uncommittedChanges).toBe(true);
    },
  );
});
