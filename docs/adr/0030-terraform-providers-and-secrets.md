# 0030. Terraform: providers, folder and secrets

Status: Accepted

## Context

Spec 14 creates production from code: Neon, Azure and a Cloudflare DNS record. Secrets must stay out of Git and, as far as possible, out of the Terraform state. The official Neon provider is still beta. There is one environment, and one person runs `terraform apply`.

## Decision

**Tool and providers.** Checked against their documentation on 2027-01-02.

| Part | Version | Why this constraint |
|---|---|---|
| Terraform | `>= 1.11` | The first version with write-only arguments. CI uses one exact version |
| `hashicorp/azurerm` | `~> 5.16` | |
| `neondatabase/neon` | `0.19.0-beta.5`, exact | Official, but beta. Terraform selects a pre-release only when it is named exactly |
| `cloudflare/cloudflare` | `~> 5.30` | |

The lock file is committed with hashes for Linux (CI) and Windows (the owner). CI runs `init` with `-lockfile=readonly`.

**State.** An `azurerm` backend, with its account values given at `terraform init`. Its storage is created by a script, in a resource group of its own.

**Folder.** One flat folder, `infra/`, with one file per concern and no modules. Nothing in `src/` refers to it. Tests in `tests/` read the files as text, as the tests of the Dockerfile do, without an HCL library.

**Secrets.**

1. Secrets of the owner enter as `ephemeral` and `sensitive` variables, with no default.
2. The database URLs come from `ephemeral "neon_connection_uri"`.
3. Both go to Key Vault through `value_wo`. No output, local value or other argument repeats them.
4. The version numbers are constants in `infra/key-vault.tf`, in Git. To rotate a secret, raise its number and apply. The two database URLs share one number, because they hold the same password.

**Identity of the app.** One user-assigned identity, used by the app and by the deletion job (ADR 0028). It gets "Key Vault Secrets User" on each of the five secrets the app reads, never on the vault, so it cannot read `database-url-direct`.

**References to secrets.** The app and the job use ids without a version, so a rotation needs no change to them.

**Role assignments need minutes to work.** The first `apply` is done in steps, as the guide of the first deployment describes. Nothing in the code waits.

## Alternatives considered

- **The community provider `kislerdm/neon`.** Not beta, but the spec replaces it with the official one.
- **Create the Neon project by hand.** No beta provider, but the project is then not described in code, and its URLs are copied by hand.
- **Modules or a folder per environment.** Useful with a second environment, which does not exist.
- **Secrets set with `az keyvault secret set`, outside Terraform.** Terraform would not ask for them on every plan. But spec 14 requires Terraform to write them, and the database URLs would pass through a person.
- **Ids of secrets with a version.** A rotation shows in the plan, but it changes the app and the job too, and a forgotten reference keeps the old value.
- **The role on the whole vault.** One assignment instead of five, but the app could read the migration URL.
- **An identity of its own for the job.** The job could then read only `database-url`. It runs the same image, built from the same code, so this protects little for one more identity.
- **A `time_sleep` resource for the role assignments.** The first `apply` could run in one step, for one more provider that is used once.

## Consequences

- **Every `plan` and `apply` asks for all secrets**, also when none changes, and for the Neon API key. The owner sets them from a password manager. A value is sent to Key Vault only when its version number changes, so a wrong value is harmless until then.
- **Terraform does not see a password that was reset in Neon.** The app fails to connect until the number of the database URLs is raised and applied.
- The state is still sensitive. For example, it holds the keys of the Log Analytics workspace. Whether the app resource stores the values behind its Key Vault references is not documented, so the first deployment searches the state for each secret.
- `prevent_destroy` stops a plan that would replace the Neon project, for example after a change of region or PostgreSQL version. It does not protect the project when its whole block is removed from the code. A test checks that both are there.
- An update of the beta provider can break the plan. Update it alone, and read the plan. The project can be imported again by its id.
- The app itself does not depend on Terraform. A broken provider stops changes of the infrastructure, not the site.

**To confirm at the first deployment:** that the ephemeral URL reaches `value_wo` in the run that creates the project. The provider documents this with an AWS resource. Also how long a rotated secret takes to reach the app.
