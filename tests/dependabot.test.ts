import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Reads the files as text, without a YAML library. Whether Dependabot accepts
// its configuration is checked on GitHub.

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r", "");

// Without comment lines, so that a comment can neither pass nor fail a check.
const config = read(".github/dependabot.yml").replace(/^ *#.*\n/gm, "");

// One block per entry of `updates`, by its ecosystem.
const updates = Object.fromEntries(
  config
    .split(/^ {2}- package-ecosystem: /m)
    .slice(1)
    .map((block) => [block.slice(0, block.indexOf("\n")), block]),
);

describe("the Dependabot configuration", () => {
  it("covers npm and GitHub Actions", () => {
    expect(config).toMatch(/^version: 2$/m);
    expect(Object.keys(updates)).toEqual(["npm", "github-actions"]);
  });

  it.each(["npm", "github-actions"])("updates %s weekly", (ecosystem) => {
    expect(updates[ecosystem]).toMatch(/^ {4}directory: \/$/m);
    expect(updates[ecosystem]).toMatch(
      /^ {4}schedule:\n {6}interval: weekly$/m,
    );
  });

  it.each(["typescript", '"@types/node"'])(
    "ignores major updates of %s",
    (name) => {
      expect(updates.npm).toContain(
        `      - dependency-name: ${name}\n` +
          '        update-types: ["version-update:semver-major"]\n',
      );
    },
  );

  it("updates react and react-dom together", () => {
    expect(updates.npm).toContain("patterns: [react, react-dom]\n");
  });
});

describe("the README", () => {
  const readme = read("README.md").replace(/\s+/g, " ");

  it.each([
    "A pull request is required, with 0 required approvals",
    "`quality`, `test`, `migrations`, `build` and `e2e` are required",
    "Branches must be up to date before merging",
    "apply to administrators",
    "Force pushes and deletion are blocked",
  ])("lists the branch protection setting: %s", (setting) => {
    expect(readme).toContain(setting);
  });

  it("says how to install the browser and run the end-to-end tests", () => {
    expect(readme).toContain("npx playwright install chromium");
    expect(readme).toContain("npm run test:e2e");
  });

  it("says to generate migrations locally when db:generate asks", () => {
    expect(readme).toContain(
      "When `db:generate` asks a question, as it does for renames, generate the migration locally",
    );
  });
});
