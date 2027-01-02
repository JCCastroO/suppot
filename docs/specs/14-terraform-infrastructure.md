# Stage 14: Terraform infrastructure

## Goal

Create the whole environment from code, inside free allowances, with secrets kept out of Git and out of Terraform state whenever possible.

**Depends on:** 13

## Scope

**In:** state storage, Neon, Key Vault, Container Apps, the daily deletion job and its alert, identities, DNS, budget.

**Out:** staging environment, private network, automatic `terraform apply`.

## Architecture

```text
Visitor -> Cloudflare DNS (DNS only) -> Azure Container Apps -> Neon PostgreSQL
                                             |
                                             +-> Key Vault (secrets)
                                             +-> OpenAI API
GitHub Container Registry -> Azure Container Apps
```

## Requirements

1. State must be in Azure Storage with encryption, versioning and locking. The storage is created once by a small bootstrap script.
2. Provider versions must be pinned and `.terraform.lock.hcl` committed.
3. The app must scale from 0 to 1 replica, with 0.5 vCPU and 1 GiB of memory.
4. Secrets must be in Key Vault. The app reads them with a user-assigned managed identity.
5. Terraform must write secrets with write-only arguments, from ephemeral values.
6. GitHub must sign in to Azure with OIDC. No Azure password is stored.
7. The subdomain must use HTTPS with the free managed certificate.
8. A budget must send an email at 50% and 100% of a small monthly amount.
9. The Neon project must be protected with `prevent_destroy`.
10. `terraform apply` is run by a person after reading the plan.

## Files

```text
infra/
  bootstrap/state-storage.sh
  versions.tf  providers.tf  variables.tf  outputs.tf
  neon.tf  key-vault.tf  container-app.tf  identity.tf  dns.tf  budget.tf
  deletion-job.tf  alerts.tf
  terraform.tfvars.example
```

One flat folder is enough. Add modules only when a second environment exists.

## Providers

| Provider | Version | Note |
|---|---|---|
| Terraform | `>= 1.11` | Needed for write-only arguments |
| `hashicorp/azurerm` | `~> 5.16` | |
| `neondatabase/neon` | `0.19.0-beta.5` | Official, still beta: the exact version is required |
| `cloudflare/cloudflare` | `~> 5.30` | |

The older community provider `kislerdm/neon` is replaced by the official one. [ADR 0030](../adr/0030-terraform-providers-and-secrets.md) records the beta choice and how secrets are handled.

## Resources

### Neon

- `neon_project` with `org_id`, `region_id = "aws-us-east-1"`, `pg_version = 18`, `history_retention_seconds = 21600` and `primary_compute` limits of 0.25.
- `ephemeral "neon_connection_uri"`: `uri_pooler` for the app, `uri` for migrations.

Free plan limits to respect: 1 GB of storage and 100 compute hours per project each month, and at most 6 hours of history. The compute sleeps after 5 minutes without use.

### Azure

- `azurerm_resource_group` in `eastus`, close to the database.
- `azurerm_key_vault` with RBAC enabled, and one `azurerm_key_vault_secret` per secret using `value_wo` and `value_wo_version`.
- `azurerm_user_assigned_identity` for the app and the deletion job, with the role Key Vault Secrets User on each of the five secrets the app reads. Never on the vault, and never on `database-url-direct`.
- `azurerm_log_analytics_workspace` with 30 days of retention and a small daily quota.
- `azurerm_container_app_environment`.
- `azurerm_container_app`: external ingress on port 3000, `allow_insecure_connections = false`, secrets by `key_vault_secret_id`, probes from stage 13, and `termination_grace_period_seconds = 300` in the `template` block ([ADR 0029](../adr/0029-shutting-down.md)). Confirm that Azure accepts 300: its reference states no maximum.
- `azurerm_container_app_job`: runs `node commands/delete-old-conversations.js` every day at 03:00 UTC ([ADR 0028](../adr/0028-deleting-old-conversations.md)).
- `azurerm_monitor_scheduled_query_rules_alert_v2` and `azurerm_monitor_action_group`: an email when the job has not succeeded for two days (ADR 0028).
- `azurerm_consumption_budget_resource_group`.

The deploy workflow changes the image, so the app and the job must ignore changes to `template[0].container[0].image`.

### GitHub identity

- A second `azurerm_user_assigned_identity` with an `azurerm_federated_identity_credential` for the GitHub environment `production`.
- Roles: the custom role of [ADR 0031](../adr/0031-azure-permissions-of-the-deploy-workflow.md) on the app, the job, the environment and the identity of the app, and Key Vault Secrets User on the `database-url-direct` secret.
- Audience: `api://AzureADTokenExchange`. Issuer: `https://token.actions.githubusercontent.com`.

Repositories created after 15 July 2026 use a subject with ids, in this form:

```text
repo:OWNER@OWNER_ID/REPO@REPO_ID:environment:production
```

GitHub documents this format for branches; the environment form is inferred from it. Print the real claim in a test run, or read it in the Azure login error, and copy it exactly.

### DNS

- `cloudflare_dns_record` CNAME: subdomain to the app's default hostname, `proxied = false`.
- `cloudflare_dns_record` TXT: `asuid.<subdomain>` with the app's domain verification id.
- `azurerm_container_app_custom_domain`, ignoring changes to `certificate_binding_type` and `container_app_environment_certificate_id`.

## First deployment

1. Run the bootstrap script.
2. Build and push the first image to GitHub Container Registry, and make the package public.
3. Set `NEON_API_KEY`, `CLOUDFLARE_API_TOKEN` and the secret variables in your terminal session.
4. Run `terraform plan`, read it, then `terraform apply`. The first time, apply in steps and wait some minutes after each step that creates roles: your own role on the vault, then the secrets and the roles of the app, then everything.
5. Run the migrations with the direct URL.
6. Issue and bind the certificate once:

```bash
az containerapp hostname bind \
  --hostname "$HOSTNAME" --resource-group "$RG" --name "$APP" \
  --environment "$ENVIRONMENT" --validation-method CNAME
```

7. Run `terraform plan` again. It must show no changes.

## Acceptance criteria

- [ ] The subdomain opens over HTTPS with a valid certificate.
- [ ] A second `terraform plan` shows no changes.
- [ ] With no visitors, the app goes to 0 replicas and Neon goes idle.
- [ ] A search of the state file finds no API key, password hash, session secret, Turnstile secret or database password.
- [ ] The app identity cannot read `database-url-direct`.
- [ ] The budget alert has the right email.
- [ ] CI runs `fmt -check` and `validate`.

## Suggested PRs

1. Bootstrap, providers, Neon and Key Vault.
2. Container App, app identity and logs.
3. DNS, certificate and budget.
4. GitHub identity and the CI job.

## Watch out for

- Treat the state as sensitive even with write-only arguments, because providers can store generated values.
- Azure role assignments take a few minutes to work. If the first apply fails with "Forbidden", wait and run it again.
- Your own user needs the role Key Vault Secrets Officer to write secrets.
- An ephemeral Neon connection needs an existing role. The project's default role avoids a two-step apply.
- Keep the Cloudflare record on "DNS only". The proxy blocks issuing and renewing the managed certificate.
- The free Container Apps allowance is shared by the whole Azure subscription. Check your other apps first.
- Use your personal Azure subscription, never an employer's or a client's.
- Once the app is reachable, upload the 200-page manual of `npm run manual:generate -- <file.pdf>` on the public host, with the real OpenAI provider. It must end as `ready` within 230 seconds. Stage 07 measured it only on a local machine.
