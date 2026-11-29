# zero-7 auf Google Cloud (europe-west6, Zürich): GKE Autopilot, Cloud SQL for PostgreSQL
# (nur private IP), Cloud Storage (S3-kompatibel per HMAC), Secret Manager,
# Workload Identity für den External Secrets Operator.

terraform {
  required_version = ">= 1.9"
  required_providers {
    google = { source = "hashicorp/google", version = "~> 6.40" }
    random = { source = "hashicorp/random", version = "~> 3.7" }
  }

  encryption {
    key_provider "pbkdf2" "main" {
      passphrase = var.state_passphrase
    }
    method "aes_gcm" "main" {
      keys = key_provider.pbkdf2.main
    }
    state {
      method   = method.aes_gcm.main
      enforced = true
    }
    plan {
      method   = method.aes_gcm.main
      enforced = true
    }
  }

  backend "gcs" {}
}

provider "google" {
  project = var.project_id
  region  = var.region
}

locals {
  name   = "z7-${var.environment}"
  labels = { project = "zero-7-platform", environment = var.environment, managed-by = "opentofu" }
}

resource "random_string" "suffix" {
  length  = 5
  upper   = false
  special = false
}

resource "google_project_service" "apis" {
  for_each = toset([
    "container.googleapis.com",
    "sqladmin.googleapis.com",
    "secretmanager.googleapis.com",
    "servicenetworking.googleapis.com",
    "compute.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

# ------------------------------------------------------------------ Netzwerk

resource "google_compute_network" "main" {
  name                    = "vpc-${local.name}"
  auto_create_subnetworks = false
  depends_on              = [google_project_service.apis]
}

resource "google_compute_subnetwork" "gke" {
  name                     = "snet-gke"
  network                  = google_compute_network.main.id
  region                   = var.region
  ip_cidr_range            = "10.40.0.0/20"
  private_ip_google_access = true
  secondary_ip_range {
    range_name    = "pods"
    ip_cidr_range = "10.48.0.0/14"
  }
  secondary_ip_range {
    range_name    = "services"
    ip_cidr_range = "10.52.0.0/20"
  }
}

resource "google_compute_global_address" "private_services" {
  name          = "psa-${local.name}"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 20
  network       = google_compute_network.main.id
}

resource "google_service_networking_connection" "private_services" {
  network                 = google_compute_network.main.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}

resource "google_compute_router" "main" {
  name    = "router-${local.name}"
  network = google_compute_network.main.id
  region  = var.region
}

resource "google_compute_router_nat" "main" {
  name                               = "nat-${local.name}"
  router                             = google_compute_router.main.name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"
}

# ------------------------------------------------------------------ Kubernetes (Autopilot)

resource "google_container_cluster" "main" {
  name                = "gke-${local.name}"
  location            = var.region
  enable_autopilot    = true
  network             = google_compute_network.main.id
  subnetwork          = google_compute_subnetwork.gke.id
  deletion_protection = var.environment == "prod"
  resource_labels     = local.labels

  ip_allocation_policy {
    cluster_secondary_range_name  = "pods"
    services_secondary_range_name = "services"
  }

  private_cluster_config {
    enable_private_nodes    = true
    enable_private_endpoint = false
  }

  release_channel {
    channel = "REGULAR"
  }
}

# ------------------------------------------------------------------ Cloud SQL

resource "random_password" "db" {
  length  = 40
  special = false
}

resource "google_sql_database_instance" "main" {
  name                = "psql-${local.name}-${random_string.suffix.result}"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = var.environment == "prod"

  settings {
    tier              = var.environment == "prod" ? "db-custom-2-7680" : "db-g1-small"
    edition           = "ENTERPRISE"
    availability_type = var.environment == "prod" ? "REGIONAL" : "ZONAL"
    user_labels       = local.labels

    ip_configuration {
      ipv4_enabled    = false
      private_network = google_compute_network.main.id
      ssl_mode        = "ENCRYPTED_ONLY"
      # CA-Modus mit Hostnamen im Zertifikat, damit die App mit voller Prüfung verbinden kann.
      # Beim ersten Rollout testen; Alternative: Cloud SQL Auth Proxy als Sidecar.
      server_ca_mode = "GOOGLE_MANAGED_CAS_CA"
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7
      backup_retention_settings {
        retained_backups = var.environment == "prod" ? 35 : 7
      }
    }
  }

  depends_on = [google_service_networking_connection.private_services]
}

resource "google_sql_database" "zero7" {
  name     = "zero7"
  instance = google_sql_database_instance.main.name
}

resource "google_sql_user" "zero7" {
  name     = "zero7"
  instance = google_sql_database_instance.main.name
  password = random_password.db.result
}

# ------------------------------------------------------------------ Cloud Storage (S3-kompatibel)

resource "google_storage_bucket" "assets" {
  name                        = "zero7-assets-${var.environment}-${random_string.suffix.result}"
  location                    = upper(var.region)
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = local.labels

  versioning {
    enabled = true
  }
}

resource "google_service_account" "assets" {
  account_id   = "zero7-assets-${var.environment}"
  display_name = "zero-7 Produktbilder (S3/HMAC)"
}

resource "google_storage_bucket_iam_member" "assets" {
  bucket = google_storage_bucket.assets.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.assets.email}"
}

resource "google_storage_hmac_key" "assets" {
  service_account_email = google_service_account.assets.email
}

# ------------------------------------------------------------------ Secret Manager

resource "random_password" "cookie" {
  length  = 64
  special = false
}

resource "random_password" "superadmin" {
  length  = 32
  special = false
}

locals {
  secrets = {
    "zero7-db-password"          = random_password.db.result
    "zero7-cookie-secret"        = random_password.cookie.result
    "zero7-superadmin-password"  = random_password.superadmin.result
    "zero7-s3-access-key-id"     = google_storage_hmac_key.assets.access_id
    "zero7-s3-secret-access-key" = google_storage_hmac_key.assets.secret
    "zero7-db-ca"                = google_sql_database_instance.main.server_ca_cert[0].cert
  }
}

resource "google_secret_manager_secret" "app" {
  for_each  = nonsensitive(toset(keys(local.secrets)))
  secret_id = each.value
  labels    = local.labels
  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

resource "google_secret_manager_secret_version" "app" {
  for_each    = google_secret_manager_secret.app
  secret      = each.value.id
  secret_data = local.secrets[each.key]
}

# ------------------------------------------------------------------ Workload Identity für External Secrets

resource "google_service_account" "eso" {
  account_id   = "zero7-eso-${var.environment}"
  display_name = "zero-7 External Secrets Operator"
}

resource "google_project_iam_member" "eso_secrets" {
  project = var.project_id
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.eso.email}"
}

resource "google_service_account_iam_member" "eso_wi" {
  service_account_id = google_service_account.eso.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "serviceAccount:${var.project_id}.svc.id.goog[external-secrets/external-secrets]"
  depends_on         = [google_container_cluster.main]
}
