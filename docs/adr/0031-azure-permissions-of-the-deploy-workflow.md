# 0031. Azure permissions of the deploy workflow

Status: Accepted

## Context

The deploy workflow (spec 15) signs in to Azure with OIDC. It updates the image of the app and of the deletion job, reads revisions, and reads `database-url-direct` for the migrations. Spec 14 gives it Contributor on the resource group. The owner prefers something narrower.

What the list of built-in roles shows (read on 2027-01-02):

- "Container Apps Contributor" and "Container Apps Jobs Contributor" can also delete, and allow every action below the app or the job. That includes `listSecrets` of the app.
- Neither holds `Microsoft.ManagedIdentity/userAssignedIdentities/assign/action`. The app and the job have a user-assigned identity, so an update may need it.
- "Container Apps Contributor" lists `containerApps/*/write`, but not `containerApps/write`. The role for jobs lists `jobs/write` by name. Whether the first form covers the app itself was not verified.

## Decision

**One custom role**, defined in Terraform, with these actions only:

| Action | For |
|---|---|
| `Microsoft.App/containerApps/read`, `.../write` | Read and update the app |
| `Microsoft.App/containerApps/revisions/read` | Wait for the new revision |
| `Microsoft.App/jobs/read`, `.../write` | Read and update the job |
| `Microsoft.App/managedEnvironments/read`, `.../join/action` | An update may name the environment |
| `Microsoft.ManagedIdentity/userAssignedIdentities/read`, `.../assign/action` | An update may name the identity of the app |

It is assigned four times: on the app, the job, the environment and the identity of the app. It is never assigned on the resource group. GitHub therefore cannot create another app there, delete anything, change a role or reach the state.

**Key Vault:** "Key Vault Secrets User" on `database-url-direct` only.

**Sign-in:** a second user-assigned identity, trusted only for the GitHub environment `production` of this repository.

## What this does not prevent

**Whoever can update the app can run code with its identity.** A malicious image can read the five secrets of the app and its database. The role removes silent reading and deletion, not this. The protection is who can deploy:

- The GitHub environment `production` must accept only the branch `main` (spec 15). The credential in Azure checks the environment, not the branch. Without that rule, a workflow on any branch of the repository could sign in.
- `main` must accept only pull requests with a passing CI. This setting of GitHub was not checked here.

## Alternatives considered

- **Contributor on the resource group**, as in spec 14. Broad enough for all the updates, but can delete the vault and the app, and create paid resources.
- **The two built-in roles.** Maintained by Microsoft, but they may still need a third role for the identity, and they can delete and list secrets.
- **The same custom role on the resource group.** One assignment, but GitHub could create new apps that use the identity of the app.
- **Two custom roles, one for the app and one for the job.** Narrower on paper only: each scope already limits which actions have an effect.

## Consequences

- The person who runs `terraform apply` must be allowed to create role definitions and role assignments, as the Owner of the subscription is.
- **Not verified until the first run of the workflow:** that these actions are enough. `az` may also read the status of a running operation, which belongs to the subscription and not to the app, or list the secrets of the app.
- If an action is missing, Azure names it in the error. Add that action, and not a wider role. Adding `listSecrets` needs a note here.
- A new kind of deployment step needs a change of this role, applied by a person.
