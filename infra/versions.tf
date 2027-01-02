# Versions and state (ADR 0030).
terraform {
  required_version = ">= 1.11"

  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 5.16"
    }
    # Beta: Terraform selects a pre-release only when it is named exactly.
    neon = {
      source  = "neondatabase/neon"
      version = "0.19.0-beta.5"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }

  # The account values of the state storage are given to `terraform init` with
  # -backend-config, and are not in Git.
  backend "azurerm" {}
}
