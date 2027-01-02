# Infrastructure

Terraform code of production ([spec 14](../docs/specs/14-terraform-infrastructure.md),
[ADR 0030](../docs/adr/0030-terraform-providers-and-secrets.md)).

## State storage

The state is sensitive. It is in an Azure Storage account, in a resource group
of its own, where the identity of GitHub has no access. A script creates it
once. Terraform does not manage it.

### Before you start

- Git for Windows, for Git Bash.
- The Azure CLI and Terraform.
- A personal Azure subscription where you are Owner, because the script assigns
  a role.

### Run the script

Open Git Bash in the root of the repository. In PowerShell, `bash` may start WSL
instead.

```bash
az login
az account set --subscription "<name of your subscription>"
az account show --query name
```

Check the name that it shows: the script starts to create things at once.

```bash
bash infra/bootstrap/state-storage.sh \
  --resource-group suppot-tfstate \
  --storage-account <unique name>
```

- The resource group holds the state only. Do not use the group of the app.
- The name of the storage account has 3 to 24 lowercase letters and digits, and
  is unique in all of Azure.
- `--container` (default `tfstate`) and `--location` (default `eastus`) are
  optional.

The script:

- registers the resource providers that the script and `infra/` use;
- creates the resource group, the storage account and a private container;
- requires TLS 1.2, blocks public access to blobs, disables the account keys and
  turns on blob versioning (Azure always encrypts the data);
- gives your user the role "Storage Blob Data Contributor" on the container, and
  waits until it works.

You can run it again with the same values, for example after an error.

## Initialize Terraform

Create `infra/backend.hcl` with the lines that the script prints:

```hcl
storage_account_name = "<unique name>"
container_name       = "tfstate"
key                  = "suppot.tfstate"
use_azuread_auth     = true
use_cli              = true
```

Git ignores this file. Then, in PowerShell or Git Bash, signed in with
`az login`:

```bash
cd infra
terraform init "-backend-config=backend.hcl"
```

`use_azuread_auth` and `use_cli` make Terraform use the sign-in of the Azure
CLI, not an account key.
Keep the quotes, which PowerShell needs.

Terraform locks the state with a lease on the blob, so two runs cannot change it
at the same time. If a run is killed and the lock stays, check that no other run
is active, then use `terraform force-unlock <lock id>`.

## Values

Copy `terraform.tfvars.example` to `terraform.tfvars`, which Git ignores, and
set your values.

The Neon provider reads its key from `NEON_API_KEY`. Set it in your terminal
session, never in a file of the repository.
