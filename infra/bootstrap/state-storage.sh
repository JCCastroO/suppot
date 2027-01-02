#!/usr/bin/env bash
# Creates the storage of the Terraform state (ADR 0030), and registers the Azure
# resource providers that infra/ uses. It is safe to run again: a create keeps
# what exists, and any error stops the script. How to run it: infra/README.md.
set -euo pipefail

# Git Bash on Windows would turn "/subscriptions/..." into a Windows path.
export MSYS_NO_PATHCONV=1

usage() {
  cat >&2 <<'USAGE'
Usage: state-storage.sh --resource-group NAME --storage-account NAME
                        [--container NAME] [--location REGION]

  --resource-group   group of the state only, never the group of the app
  --storage-account  3 to 24 lowercase letters and digits, unique in all Azure
  --container        default: tfstate
  --location         default: eastus
USAGE
  exit 2
}

resource_group=""
storage_account=""
container="tfstate"
location="eastus"

while (($# > 0)); do
  (($# >= 2)) || usage
  case "$1" in
    --resource-group) resource_group="$2" ;;
    --storage-account) storage_account="$2" ;;
    --container) container="$2" ;;
    --location) location="$2" ;;
    *) usage ;;
  esac
  shift 2
done

[[ -n $resource_group && -n $storage_account && -n $container && -n $location ]] || usage

# The Azure CLI on Windows can end its lines with CRLF.
az_value() {
  az "$@" --output tsv | tr -d '\r'
}

# Assigned first: an error inside the echo would not stop the script.
subscription="$(az_value account show --query name)"
echo "Subscription: $subscription"

# Microsoft.Storage is for this script, the others are for infra/.
for namespace in Microsoft.Storage Microsoft.App Microsoft.OperationalInsights \
  Microsoft.KeyVault Microsoft.ManagedIdentity Microsoft.Insights \
  Microsoft.Consumption; do
  echo "Registering $namespace"
  az provider register --namespace "$namespace" --wait --output none
done

echo "Creating the resource group $resource_group"
az group create --name "$resource_group" --location "$location" --output none

# Azure always encrypts the account. This fails when the name belongs to someone
# else, or to another resource group.
echo "Creating the storage account $storage_account"
az storage account create \
  --name "$storage_account" \
  --resource-group "$resource_group" \
  --location "$location" \
  --kind StorageV2 \
  --sku Standard_LRS \
  --https-only true \
  --min-tls-version TLS1_2 \
  --allow-blob-public-access false \
  --allow-shared-key-access false \
  --output none

az storage account blob-service-properties update \
  --account-name "$storage_account" \
  --resource-group "$resource_group" \
  --enable-versioning true \
  --output none

# container-rm goes through Azure Resource Manager, so it does not wait for the
# data role below.
echo "Creating the container $container"
az storage container-rm create \
  --name "$container" \
  --storage-account "$storage_account" \
  --resource-group "$resource_group" \
  --public-access off \
  --output none

# Owner of the subscription does not give access to the blobs: this role does.
echo "Giving your user access to the blobs of the container"
user_id="$(az_value ad signed-in-user show --query id)"
account_id="$(az_value storage account show --name "$storage_account" \
  --resource-group "$resource_group" --query id)"
az role assignment create \
  --assignee-object-id "$user_id" \
  --assignee-principal-type User \
  --role "Storage Blob Data Contributor" \
  --scope "$account_id/blobServices/default/containers/$container" \
  --output none

echo "Waiting for the role to work, which can take some minutes"
attempts=1
until error="$(az storage blob list --account-name "$storage_account" \
  --container-name "$container" --auth-mode login --num-results 1 \
  --output none 2>&1)"; do
  if ((attempts == 30)); then
    echo "$error" >&2
    echo "No access to the container yet. Run the script again later." >&2
    exit 1
  fi
  attempts=$((attempts + 1))
  sleep 20
done

cat <<VALUES

Done. Put these lines in infra/backend.hcl, which Git ignores:

storage_account_name = "$storage_account"
container_name       = "$container"
key                  = "suppot.tfstate"
use_azuread_auth     = true
use_cli              = true
VALUES
