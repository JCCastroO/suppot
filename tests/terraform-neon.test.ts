import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { readTerraform } from "./support/terraform";

// Reads the Neon project as text (spec 14, ADR 0030).

const files = readTerraform();
const allCode = Object.values(files).join("\n");

// One space around each "=", which `terraform fmt` aligns with spaces.
const normalize = (code: string) => code.replace(/ +=/g, " =");

// A top-level block of formatted code: from its header to the first "}" at the
// start of a line. Empty when the header is not there.
function block(code: string, header: string): string {
  const start = code.indexOf(`${header} {\n`);
  if (start === -1) return "";
  return code.slice(start, code.indexOf("\n}", start) + 2);
}

const neon = normalize(files["neon.tf"] ?? "");
const project = block(neon, 'resource "neon_project" "main"');
const connection = block(neon, 'ephemeral "neon_connection_uri" "main"');

describe("the Neon project", () => {
  it.each([
    "org_id = var.neon_org_id",
    'region_id = "aws-us-east-1"',
    "pg_version = 18",
    "history_retention_seconds = 21600",
    "store_password = true",
  ])("sets %s", (line) => {
    expect(project).toMatch(new RegExp(`^  ${line}$`, "m"));
  });

  it("limits the primary compute to 0.25 CU", () => {
    expect(project).toContain(
      "primary_compute = {\n" +
        "    autoscaling_limit_min_cu = 0.25\n" +
        "    autoscaling_limit_max_cu = 0.25\n" +
        "  }",
    );
  });

  // prevent_destroy does not help when the whole block is removed, so the test
  // of the block matters too.
  it("exists and cannot be destroyed", () => {
    expect(project).toContain("lifecycle {\n    prevent_destroy = true\n  }");
  });

  it("is the only Neon project", () => {
    expect(allCode.match(/^resource\s+"neon_project"/gm)).toHaveLength(1);
  });

  it("has no other role, database or branch", () => {
    expect(allCode).not.toMatch(/resource\s+"neon_(role|database|branch)"/);
  });

  it("takes the organization from a variable without a default", () => {
    const variable = block(
      normalize(files["variables.tf"] ?? ""),
      'variable "neon_org_id"',
    );

    expect(variable).toContain("type = string");
    expect(variable).not.toContain("default");
  });

  it("has a placeholder for the organization in the example values", () => {
    const example = readFileSync(
      new URL("../infra/terraform.tfvars.example", import.meta.url),
      "utf8",
    );

    expect(example).toMatch(/^neon_org_id = "org-example-name-00000000"\r?$/m);
  });
});

describe("the Neon connection URIs", () => {
  it.each([
    "project_id = neon_project.main.id",
    "branch_id = neon_project.main.branch.id",
    "endpoint_id = neon_project.main.primary_compute.id",
    "database = neon_project.main.database_name",
    "role = neon_project.main.database_user",
  ])("takes %s from the project", (line) => {
    expect(connection).toMatch(new RegExp(`^  ${line}$`, "m"));
  });

  // Each condition is pinned as exact text, up to its message, so that nothing
  // can be added to it, such as "|| true".
  it("checks that no URI is empty", () => {
    expect(connection).toContain(
      [
        'condition = self.uri != null && self.uri != "" && self.uri_pooler != null && self.uri_pooler != ""',
        '      error_message = "Neon returned an empty connection URI."',
      ].join("\n"),
    );
  });

  it("checks that both URIs are of the same endpoint", () => {
    expect(connection).toContain(
      [
        "condition = try(",
        '        regex("^postgres(?:ql)?://[^/]*@([^/:?]+)", self.uri_pooler)[0] ==',
        '        replace(regex("^postgres(?:ql)?://[^/]*@([^/:?]+)", self.uri)[0], "/^([^.]+)/", "$1-pooler"),',
        "        false",
        "      )",
        '      error_message = "The pooled and the direct connection URI of Neon are not of the same endpoint."',
      ].join("\n"),
    );
  });

  // A message with a value could show the password.
  it("fails with fixed messages", () => {
    const messages = connection.match(/error_message = .*/g);

    expect(messages).toHaveLength(2);
    for (const message of messages!) {
      expect(message).toMatch(/^error_message = "[^"$]*"$/);
    }
  });

  it("is read by an ephemeral resource only", () => {
    expect(allCode.match(/^.*"neon_connection_uri".*$/gm)).toEqual([
      'ephemeral "neon_connection_uri" "main" {',
    ]);
  });

  // Outside its own block, only a write-only argument may take a URI: no
  // output, local value or other argument (ADR 0030).
  it("gives a URI to write-only arguments only", () => {
    const uses = allCode
      .split("\n")
      .filter((line) => line.includes("ephemeral.neon_connection_uri"));

    for (const line of uses) {
      expect(line).toMatch(/^\s*value_wo\s*=/);
    }
  });

  // The project holds no URI in this provider version. This stops the use of
  // one that a later version may add.
  it("takes no URI or password from the project", () => {
    expect(allCode).not.toMatch(/neon_project\.\w+\.[\w.]*(uri|password)/);
  });
});
