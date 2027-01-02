# Stage 15: Deploy workflow

## Goal

A merge to `main` reaches production automatically, and a bad release can be reverted in minutes.

**Depends on:** 03, 14

## Scope

**In:** image publishing, migrations, deployment, check after deploy, rollback.

**Out:** staging, gradual rollout, automatic infrastructure changes.

## Requirements

1. Deployment must run only after CI passes on `main`, or manually with a chosen commit from `main`.
2. Images must be tagged with the commit SHA and deployed by digest. `latest` is never deployed.
3. The job must use the GitHub environment `production` and OIDC. The environment must accept only the branch `main`, because Azure checks the environment and not the branch ([ADR 0031](../adr/0031-azure-permissions-of-the-deploy-workflow.md)).
4. Only one deployment may run at a time, and a running one must not be cancelled.
5. Migrations must run before the new version starts. If they fail, the deployment stops.
6. Migrations must stay compatible with the version that is still running.
7. After deployment, the workflow must check the new version. If the check fails, it must restore the previous image.
8. No secret may be printed.

## Workflow

File: `.github/workflows/deploy.yml`

| Job | Permissions | Steps |
|---|---|---|
| `image` | `contents: read`, `packages: write` | Build `linux/amd64`, push to GHCR, output the digest |
| `migrate` | `contents: read`, `id-token: write` | Sign in, read the direct URL from Key Vault, mask it, run `npm run db:migrate` |
| `deploy` | `contents: read`, `id-token: write` | Save the current image, update the app, check, restore on failure. After a successful check, update the image of the deletion job ([ADR 0028](../adr/0028-deleting-old-conversations.md)) |

Core command:

```bash
az containerapp update \
  --resource-group "$RG" --name "$APP" \
  --image "ghcr.io/jccastroo/suppot@$DIGEST"
```

Store `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `RG`, `APP` and `JOB` as GitHub environment variables. They are identifiers, not passwords.

## Check after deploy

1. Wait until the new revision is running.
2. `GET /api/health` must return the deployed commit SHA. Add a `version` field to the endpoint.
3. `GET /api/health/ready` must return 200, with retries for up to 60 seconds because app and database may be waking up.
4. `GET /` must return 200.

Do not ask the paid model a question in this check.

## Safe migrations

| Change | How |
|---|---|
| Add a column | Nullable or with a default, in one release |
| Rename or remove a column | Add the new one, move the code, remove the old one in a later release |
| Change the embedding model | New column, reprocess documents, switch, remove the old column later |

## Rollback

- **App:** run the workflow manually with the last good commit.
- **Database:** write a new migration that fixes the problem. Neon Free keeps at most 6 hours of history, so restore is a last resort.
- Document both in `docs/runbook.md`.

## Acceptance criteria

- [ ] A merge to `main` updates the site without manual steps.
- [ ] A commit that fails CI is never deployed.
- [ ] A failing migration leaves the old version running.
- [ ] A version that does not start is replaced by the previous image.
- [ ] A manual rollback was practiced once and its duration written in the runbook.
- [ ] GitHub stores no Azure password and no database URL.

## Suggested PRs

1. Publish the image.
2. OIDC sign-in, migrations and deployment.
3. Checks, automatic restore and runbook.

## Watch out for

- The first run proves the sign-in to Azure and the custom role of ADR 0031. If Azure names a missing action, add that one action and not a wider role.
- GHCR image names must be lowercase: `ghcr.io/jccastroo/suppot`.
- With `workflow_run`, check that the CI result was `success` and use the commit that CI tested, not the newest one.
- `az` alone does not load the database URL safely. Mask it with `::add-mask::` before writing it to the job environment.
- `GET /api/health` must run at request time. Use `await connection()`, or the build may store its response.
- After the first deployment by this workflow, repeat by hand the upload of the 200-page manual on the public host (see stage 07). It is not part of the check after deploy, because it calls the paid model.
