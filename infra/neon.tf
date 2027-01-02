# The database of production (spec 14, ADR 0030).

# The default branch, endpoint, database and role of the project are enough.
resource "neon_project" "main" {
  org_id     = var.neon_org_id
  name       = "suppot"
  region_id  = "aws-us-east-1"
  pg_version = 18

  # The most that the free plan allows.
  history_retention_seconds = 21600

  # The connection URIs need the stored password.
  store_password = true

  primary_compute = {
    autoscaling_limit_min_cu = 0.25
    autoscaling_limit_max_cu = 0.25
  }

  # A replacement would delete the data.
  lifecycle {
    prevent_destroy = true
  }
}

# The URIs hold the password, so they are ephemeral: Terraform never writes them
# to the state or to a plan (ADR 0030). uri_pooler is for the app and uri is for
# migrations (ADR 0012).
ephemeral "neon_connection_uri" "main" {
  project_id  = neon_project.main.id
  branch_id   = neon_project.main.branch.id
  endpoint_id = neon_project.main.primary_compute.id
  database    = neon_project.main.database_name
  role        = neon_project.main.database_user

  # The messages are fixed text, so they never show a URI.
  lifecycle {
    postcondition {
      condition     = self.uri != null && self.uri != "" && self.uri_pooler != null && self.uri_pooler != ""
      error_message = "Neon returned an empty connection URI."
    }

    # The pooled host is the direct host with "-pooler" after the endpoint id,
    # which is its first label. try() turns an unreadable URI into a failure.
    postcondition {
      condition = try(
        regex("^postgres(?:ql)?://[^/]*@([^/:?]+)", self.uri_pooler)[0] ==
        replace(regex("^postgres(?:ql)?://[^/]*@([^/:?]+)", self.uri)[0], "/^([^.]+)/", "$1-pooler"),
        false
      )
      error_message = "The pooled and the direct connection URI of Neon are not of the same endpoint."
    }
  }
}
