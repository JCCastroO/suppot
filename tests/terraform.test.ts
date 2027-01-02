import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { readTerraform } from "./support/terraform";

// Reads the Terraform code as text (ADR 0030). The terraform job of CI runs
// Terraform itself.

const root = new URL("../", import.meta.url);

const read = (path: string) =>
  readFileSync(new URL(path, root), "utf8").replaceAll("\r", "");

const files = readTerraform();
const allCode = Object.values(files).join("\n");

// One space around each "=", which `terraform fmt` aligns with spaces.
const versions = files["versions.tf"].replace(/ +/g, " ");

const providers = [
  ["azurerm", "hashicorp/azurerm", "~> 5.16"],
  ["neon", "neondatabase/neon", "0.19.0-beta.5"],
  ["cloudflare", "cloudflare/cloudflare", "~> 5.30"],
];

describe("the Terraform versions", () => {
  it("requires Terraform 1.11 or later", () => {
    expect(versions).toContain('required_version = ">= 1.11"');
  });

  it.each(providers)("requires the provider %s", (name, source, version) => {
    expect(versions).toContain(
      `${name} = {\n source = "${source}"\n version = "${version}"\n }`,
    );
  });

  it("requires these three providers only", () => {
    expect(versions.match(/source =/g)).toHaveLength(providers.length);
  });
});

describe("the Terraform providers", () => {
  it.each(providers)("configures %s", (name) => {
    expect(files["providers.tf"]).toMatch(
      new RegExp(`^provider "${name}" \\{`, "m"),
    );
  });

  it("configures providers in providers.tf only", () => {
    expect(allCode.match(/^\s*provider\s+"/gm)).toHaveLength(providers.length);
  });

  // Only the file of the providers: resources may use these names, such as the
  // tenant_id of a key vault.
  it("gives no provider a credential", () => {
    expect(files["providers.tf"]).not.toMatch(
      /\b(subscription_id|tenant_id|client_id|client_secret|client_certificate\w*|access_key|sas_token|api_key|api_token|api_user_service_key|email)\s*=/,
    );
  });
});

describe("the Terraform state", () => {
  it("is in an azurerm backend that holds no value", () => {
    expect(allCode.match(/\bbackend\b.*/g)).toEqual(['backend "azurerm" {}']);
  });
});

describe("the Terraform lock file", () => {
  // One block per provider, by its source.
  const locks = Object.fromEntries(
    read("infra/.terraform.lock.hcl")
      .split(/^provider "registry\.terraform\.io\//m)
      .slice(1)
      .map((block) => [block.slice(0, block.indexOf('"')), block]),
  );

  it("locks the three providers", () => {
    expect(Object.keys(locks).sort()).toEqual(
      providers.map(([, source]) => source).sort(),
    );
  });

  // Terraform writes one h1: hash per platform given to `providers lock`:
  // linux_amd64 for CI and windows_amd64 for the owner.
  it.each(providers)(
    "locks %s for two platforms",
    (_name, source, version) => {
      expect(locks[source]).toContain(`constraints = "${version}"`);
      expect(locks[source].match(/"h1:/g)).toHaveLength(2);
    },
  );

  it("locks the beta version of neon", () => {
    expect(locks["neondatabase/neon"]).toMatch(
      /^ {2}version += "0\.19\.0-beta\.5"$/m,
    );
  });
});

describe(".gitignore and Terraform", () => {
  // git check-ignore exits 0 for an ignored path and 1 otherwise.
  const isIgnored = (path: string) =>
    spawnSync("git", ["check-ignore", "--quiet", "--no-index", path], {
      cwd: root,
    }).status;

  it.each([
    "infra/.terraform/providers/provider.exe",
    "infra/.terraform/terraform.tfstate",
    "infra/terraform.tfstate",
    "infra/terraform.tfstate.backup",
    "infra/.terraform.tfstate.lock.info",
    "infra/tfplan",
    "infra/tfplan.out",
    "infra/plan.out",
    "infra/production.tfplan",
    "infra/terraform.tfvars",
    "infra/production.auto.tfvars",
    "infra/production.tfvars.json",
    "infra/backend.hcl",
    "infra/production.backend.hcl",
    "infra/production.azurerm.tfbackend",
    "infra/crash.log",
  ])("ignores %s", (path) => {
    expect(isIgnored(path)).toBe(0);
  });

  it.each([
    "infra/.terraform.lock.hcl",
    "infra/terraform.tfvars.example",
    "infra/versions.tf",
    "infra/bootstrap/state-storage.sh",
  ])("does not ignore %s", (path) => {
    expect(isIgnored(path)).toBe(1);
  });
});

describe("ADR 0030", () => {
  it("is accepted", () => {
    expect(read("docs/adr/0030-terraform-providers-and-secrets.md")).toMatch(
      /^Status: Accepted$/m,
    );
  });
});
