# No credentials here: each provider reads them from the environment.

# The Azure CLI sign-in, and ARM_SUBSCRIPTION_ID.
provider "azurerm" {
  features {}
}

# NEON_API_KEY
provider "neon" {}

# CLOUDFLARE_API_TOKEN
provider "cloudflare" {}
