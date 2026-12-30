import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Reads the workflow as text, without a YAML library. How GitHub runs it is
// checked on GitHub.

const workflow = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
).replaceAll("\r", "");

// Without comment lines, so that a comment can neither pass nor fail a check.
const code = workflow.replace(/^ *#.*\n/gm, "");

/** The lines indented under a top-level key. */
function section(key: string): string {
  const match = code.match(new RegExp(`^${key}:\n((?:(?: .*)?\n)*)`, "m"));
  return match?.[1].trimEnd() ?? "";
}

// A job starts at a key indented by two spaces.
const jobs = Object.fromEntries(
  section("jobs")
    .split(/^ {2}(?=\S)/m)
    .filter(Boolean)
    .map((block) => [block.slice(0, block.indexOf(":")), block]),
);

// The rules for every job apply to all the jobs of the file.
const jobNames = Object.keys(jobs);

const commands = (job: string) =>
  [...jobs[job].matchAll(/^ +(?:- )?run: (.+)$/gm)].map((match) => match[1]);

describe("the CI workflow", () => {
  it("has the jobs quality, test, migrations, build and e2e", () => {
    expect(jobNames).toEqual(["quality", "test", "migrations", "build", "e2e"]);
  });

  it("runs on pull requests and on pushes to main only", () => {
    expect(section("on")).toBe("  pull_request:\n  push:\n    branches: [main]");
    expect(workflow).not.toContain("pull_request_target");
  });

  it("can only read the repository", () => {
    expect(section("permissions")).toBe("  contents: read");
    // No job replaces the permissions of the workflow.
    expect(code.match(/permissions/g)).toHaveLength(1);
  });

  it("gives each run on main its own group, and cancels only PR runs", () => {
    expect(section("concurrency")).toBe(
      [
        "  group: ci-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
        "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
      ].join("\n"),
    );
    // No job has a group of its own.
    expect(code.match(/concurrency/g)).toHaveLength(1);
  });

  it.each(jobNames)("installs with npm ci and .nvmrc in %s", (job) => {
    expect(commands(job)[0]).toBe("npm ci");
    expect(jobs[job]).toMatch(
      /uses: actions\/setup-node@.*\n +with:\n +node-version-file: \.nvmrc\n/,
    );
    expect(jobs[job]).not.toMatch(/node-version:/);
  });

  it.each([
    ["quality", ["npm run lint", "npm run typecheck"]],
    ["test", ["npx vitest run"]],
    [
      "migrations",
      [
        'npm run db:generate | tee "$RUNNER_TEMP/generate.log"',
        'test -z "$(git status --porcelain drizzle)"',
        'grep "No schema changes" "$RUNNER_TEMP/generate.log"',
      ],
    ],
    ["build", ["npm run build"]],
    ["e2e", ["npx playwright install --with-deps chromium", "npm run test:e2e"]],
  ])("runs the checks of %s", (job, checks) => {
    expect(commands(job)).toEqual(["npm ci", ...checks]);
  });

  it("pins every action to a commit SHA, with its version in a comment", () => {
    const uses = code.match(/uses:.*/g) ?? [];

    expect(uses).toHaveLength(2 * jobNames.length);
    for (const line of uses) {
      expect(line).toMatch(
        /^uses: actions\/(checkout|setup-node)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
      );
    }
  });

  it("uses no secret, API key or database URL", () => {
    expect(workflow).not.toMatch(/\bsecrets\b|OPENAI_API_KEY|DATABASE_URL/i);
    expect(workflow).not.toContain("postgres://");
  });

  it("filters no trigger or job by path", () => {
    expect(code).not.toMatch(/\bpaths(-ignore)?:/);
    // A skipped job would leave a required check without a result.
    expect(code).not.toMatch(/^ +(?:- )?if:/m);
  });

  it.each(jobNames)("limits the run time of %s", (job) => {
    expect(jobs[job]).toMatch(/^ {4}timeout-minutes: \d+$/m);
  });
});
