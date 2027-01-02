import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { projectRoot } from "./support/command";

// Runs the bootstrap script with a fake `az`, which only records its arguments.
// Nothing here reaches Azure.

const script = "infra/bootstrap/state-storage.sh";

const read = (path: string) => readFileSync(join(projectRoot, path), "utf8");

// On Windows, `bash` can be the one of WSL, so take the one of Git.
const bash =
  process.platform === "win32"
    ? join(
        spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim(),
        "../../../bin/bash.exe",
      )
    : "bash";

// `az` and `sleep` are exported functions, which the script inherits. The values
// it returns end with CRLF, as those of the Azure CLI on Windows can. A command
// that starts with AZ_FAIL fails, up to AZ_FAIL_TIMES times.
const withFakeAz = `
az() {
  printf '%s\\n' "$*" >> "$AZ_LOG"
  if [[ -n $AZ_FAIL && "$*" == "$AZ_FAIL"* ]] &&
    (($(grep -c "^$AZ_FAIL" "$AZ_LOG") <= AZ_FAIL_TIMES)); then
    echo "ERROR: fake failure" >&2
    return 1
  fi
  case "$*" in
    "role assignment create"*) echo "pathconv=$MSYS_NO_PATHCONV" >> "$AZ_LOG" ;;
    "ad signed-in-user show"*) printf 'user-object-id\\r\\n' ;;
    "storage account show"*) printf '/subscriptions/fake/account-id\\r\\n' ;;
  esac
}
sleep() { :; }
export -f az sleep
exec bash "$@"
`;

const names = [
  "--resource-group",
  "state-group",
  "--storage-account",
  "stateaccount",
];

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "state-storage-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function run(args: string[] = names, { fail = "", times = 1000 } = {}) {
  const log = join(folder, "az.log").replaceAll("\\", "/");
  rmSync(log, { force: true });

  const { status, stdout, stderr } = spawnSync(
    bash,
    ["-c", withFakeAz, "bash", script, ...args],
    {
      cwd: projectRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        MSYS_NO_PATHCONV: "",
        // No sign-in, should a real `az` ever run.
        AZURE_CONFIG_DIR: folder,
        AZ_LOG: log,
        AZ_FAIL: fail,
        AZ_FAIL_TIMES: String(times),
      },
    },
  );
  const calls = spawnSync(bash, ["-c", 'cat "$1" 2>/dev/null', "bash", log], {
    encoding: "utf8",
  })
    .stdout.split("\n")
    .filter(Boolean);

  return { status, stdout, stderr, calls };
}

/** The one call that starts with this command. */
function call(calls: string[], command: string): string {
  const found = calls.filter((line) => line.startsWith(`${command} `));
  expect(found).toHaveLength(1);
  return found[0];
}

describe("the bootstrap of the state storage", () => {
  // Each run starts a few processes, which is slow on Windows.
  const timeout = 30_000;

  it(
    "creates the group, the account and a private container",
    () => {
      const { status, calls } = run();

      expect(status).toBe(0);
      expect(call(calls, "group create")).toContain(
        "--name state-group --location eastus",
      );
      expect(call(calls, "storage account create")).toContain(
        "--name stateaccount --resource-group state-group",
      );
      expect(call(calls, "storage container-rm create")).toContain(
        "--name tfstate --storage-account stateaccount " +
          "--resource-group state-group --public-access off",
      );
    },
    timeout,
  );

  it(
    "takes the container and the region from parameters",
    () => {
      const { calls, stdout } = run([
        ...names,
        "--container",
        "other",
        "--location",
        "westus",
      ]);

      expect(call(calls, "group create")).toContain("--location westus");
      expect(call(calls, "storage container-rm create")).toContain(
        "--name other ",
      );
      expect(stdout).toContain('container_name       = "other"');
    },
    timeout,
  );

  it.each([
    [[]],
    [["--resource-group", "state-group"]],
    [["--storage-account", "stateaccount"]],
    [[...names, "--container"]],
    [[...names, "--unknown", "value"]],
  ])(
    "stops before any az command with the arguments %j",
    (args) => {
      const { status, stderr, calls } = run(args);

      expect(status).toBe(2);
      expect(stderr).toContain("Usage:");
      expect(calls).toEqual([]);
    },
    timeout,
  );

  it(
    "turns on versioning, TLS 1.2 and the block of public access",
    () => {
      const { calls } = run();
      const account = call(calls, "storage account create");

      expect(account).toContain("--min-tls-version TLS1_2");
      expect(account).toContain("--https-only true");
      expect(account).toContain("--allow-blob-public-access false");
      expect(
        call(calls, "storage account blob-service-properties update"),
      ).toContain("--enable-versioning true");
      // The default encryption of Azure is left as it is.
      expect(calls.join("\n")).not.toContain("--encryption");
    },
    timeout,
  );

  it(
    "gives the signed-in user the data role, and uses no account key",
    () => {
      const { calls } = run();
      const role = call(calls, "role assignment create");

      expect(role).toContain(
        "--assignee-object-id user-object-id --assignee-principal-type User",
      );
      expect(role).toContain("--role Storage Blob Data Contributor");
      expect(role).toContain(
        "--scope /subscriptions/fake/account-id/blobServices/default/containers/tfstate",
      );
      // Git Bash must not rewrite the scope.
      expect(calls).toContain("pathconv=1");
      expect(call(calls, "storage account create")).toContain(
        "--allow-shared-key-access false",
      );
      expect(call(calls, "storage blob list")).toContain("--auth-mode login");
      expect(calls.join("\n")).not.toMatch(/account[- ]key|keys list/);
    },
    timeout,
  );

  it(
    "registers the resource providers, the one of storage first",
    () => {
      const { calls } = run();
      const registered = calls.filter((line) =>
        line.startsWith("provider register "),
      );

      expect(registered).toEqual(
        [
          "Storage",
          "App",
          "OperationalInsights",
          "KeyVault",
          "ManagedIdentity",
          "Insights",
          "Consumption",
        ].map(
          (name) =>
            `provider register --namespace Microsoft.${name} --wait --output none`,
        ),
      );
    },
    timeout,
  );

  // Azure accepts each of these commands for what already exists, which only a
  // real run can show. The script must not ask for an error instead.
  it(
    "runs the same commands again, and none fails on what exists",
    () => {
      const first = run();
      const second = run();

      expect(second.status).toBe(0);
      expect(second.calls).toEqual(first.calls);
      expect(second.calls.join("\n")).not.toContain("--fail-on-exist");
    },
    timeout,
  );

  it(
    "stops before any change when az is not signed in",
    () => {
      const { status, calls } = run(names, { fail: "account show" });

      expect(status).not.toBe(0);
      expect(calls).toHaveLength(1);
    },
    timeout,
  );

  it(
    "stops when the account cannot be created, such as a taken name",
    () => {
      const { status, calls } = run(names, { fail: "storage account create" });

      expect(status).not.toBe(0);
      expect(calls.at(-1)).toMatch(/^storage account create /);
    },
    timeout,
  );

  it(
    "waits until the role works",
    () => {
      const { status, calls } = run(names, {
        fail: "storage blob list",
        times: 2,
      });

      expect(status).toBe(0);
      expect(
        calls.filter((line) => line.startsWith("storage blob list ")),
      ).toHaveLength(3);
    },
    timeout,
  );

  it(
    "gives up after 30 tries, and shows the error of az",
    () => {
      const { status, stderr, calls } = run(names, {
        fail: "storage blob list",
      });

      expect(status).toBe(1);
      expect(stderr).toContain("ERROR: fake failure");
      expect(
        calls.filter((line) => line.startsWith("storage blob list ")),
      ).toHaveLength(30);
    },
    timeout,
  );
});

describe("the file of the bootstrap script", () => {
  it("passes bash -n", () => {
    expect(spawnSync(bash, ["-n", script], { cwd: projectRoot }).status).toBe(0);
  });

  it("has LF line endings, which Git enforces", () => {
    expect(read(script)).not.toContain("\r");
    expect(
      spawnSync("git", ["check-attr", "eol", "--", script], {
        cwd: projectRoot,
        encoding: "utf8",
      }).stdout.trim(),
    ).toBe(`${script}: eol: lf`);
  });

  it("holds no subscription or tenant id, nor does any file of infra/", () => {
    // What is committed, or would be: Git leaves out the local values.
    const files = spawnSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "infra"],
      { cwd: projectRoot, encoding: "utf8" },
    )
      .stdout.split("\n")
      .filter(Boolean);

    expect(files.length).toBeGreaterThan(3);
    for (const path of files) {
      expect(read(path), path).not.toMatch(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
      );
    }
  });
});

describe("infra/README.md", () => {
  const readme = read("infra/README.md").replaceAll("\r", "");

  it("says how to run the script from Windows", () => {
    expect(readme).toContain("Open Git Bash");
    expect(readme).toContain("bash infra/bootstrap/state-storage.sh");
  });

  it("says how to run terraform init with the backend values", () => {
    expect(readme).toContain('terraform init "-backend-config=backend.hcl"');
    for (const name of [
      "storage_account_name",
      "container_name",
      "key",
      "use_azuread_auth",
      "use_cli",
    ]) {
      expect(readme).toMatch(new RegExp(`^${name} +=`, "m"));
    }
  });

  it("says that the blob lease locks the state", () => {
    expect(readme).toContain("locks the state with a lease on the blob");
  });
});
