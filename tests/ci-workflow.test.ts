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

// The terraform job checks infra/ only, and runs no Node.js code.
const nodeJobNames = jobNames.filter((job) => job !== "terraform");

// The docker job installs its packages inside the image, not on the runner.
const npmJobNames = nodeJobNames.filter((job) => job !== "docker");

const nodeActions = ["actions/checkout", "actions/setup-node"];
const terraformActions = ["actions/checkout", "hashicorp/setup-terraform"];

describe("the CI workflow", () => {
  it("has the jobs quality, test, migrations, build, e2e, docker and terraform", () => {
    expect(jobNames).toEqual([
      "quality",
      "test",
      "migrations",
      "build",
      "e2e",
      "docker",
      "terraform",
    ]);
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

  it.each(npmJobNames)("installs with npm ci first in %s", (job) => {
    expect(commands(job)[0]).toBe("npm ci");
  });

  it.each(nodeJobNames)("takes the Node version from .nvmrc in %s", (job) => {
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

  it("builds the image for linux/amd64 without pushing, then checks it", () => {
    // These two commands only: no build argument and no push.
    expect(commands("docker")).toEqual([
      "docker build --platform linux/amd64 --tag suppot:ci .",
      "node tests/image/check-image.mts suppot:ci",
    ]);
    expect(jobs.docker).not.toMatch(/^ *env:|push|login/m);
  });

  // The job runs a script, so the rules about OpenAI and about values of the
  // runner are checked there.
  it("checks the image with the fake AI provider and no value of the runner", () => {
    const script = readFileSync(
      new URL("image/check-image.mts", import.meta.url),
      "utf8",
    );

    expect(script).toContain('AI_PROVIDER: "fake"');
    expect(script).not.toContain("OPENAI");
    // It reads no variable of the environment, but for the code it runs in the
    // image.
    expect(script.match(/process\.env\.\w+/g)).toEqual([
      "process.env.ADMIN_PASSWORD_HASH",
      "process.env.PASSWORD",
    ]);
  });

  it("checks infra/ with one exact Terraform version, and its script", () => {
    expect(commands("terraform")).toEqual([
      "terraform fmt -check -recursive",
      "terraform init -backend=false -lockfile=readonly",
      "terraform validate",
      "bash -n bootstrap/state-storage.sh",
    ]);
    expect(jobs.terraform).toMatch(
      /^ {4}defaults:\n {6}run:\n {8}working-directory: infra$/m,
    );
    expect(jobs.terraform).toMatch(
      /uses: hashicorp\/setup-terraform@.*\n +with:\n +terraform_version: \d+\.\d+\.\d+\n/,
    );
    // No variable, so no credential.
    expect(jobs.terraform).not.toMatch(/^ *env:|TF_|ARM_|_TOKEN|_KEY/m);
  });

  it.each(jobNames)("uses only the actions it needs in %s", (job) => {
    const actions = [...jobs[job].matchAll(/uses: ([^@\n]+)/g)].map(
      (match) => match[1],
    );

    expect(actions).toEqual(
      job === "terraform" ? terraformActions : nodeActions,
    );
  });

  it("pins every action to a commit SHA, with its version in a comment", () => {
    const uses = code.match(/uses:.*/g) ?? [];

    expect(uses).toHaveLength(2 * jobNames.length);
    for (const line of uses) {
      expect(line).toMatch(/^uses: [\w/-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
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
