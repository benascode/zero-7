# zero-7 on Google Cloud (europe-west6, Zurich): GKE Autopilot, Cloud SQL for PostgreSQL
# (private IP only), Cloud Storage (S3-compatible through HMAC), Secret Manager,
# Workload Identity for the External Secrets Operator.

terraform {
  required_version = ">= 1.13"
  required_providers {
    google = { source = "hashicorp/google", version = "~> 8.12" }
    random = { source = "hashicorp/random", version = "~> 3.9" }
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
    "dns.googleapis.com",
    "cloudkms.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

# ------------------------------------------------------------------ Network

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
  log_config {
    aggregation_interval = "INTERVAL_5_SEC"
    flow_sampling        = 0.5
    metadata             = "INCLUDE_ALL_METADATA"
  }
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

resource "google_service_account" "nodes" {
  account_id   = "gke-nodes-${var.environment}"
  display_name = "GKE nodes zero-7 ${var.environment}"
  depends_on   = [google_project_service.apis]
}

resource "google_project_iam_member" "nodes" {
  project = var.project_id
  role    = "roles/container.defaultNodeServiceAccount"
  member  = "serviceAccount:${google_service_account.nodes.email}"
}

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

  master_authorized_networks_config {
    dynamic "cidr_blocks" {
      for_each = var.api_allowed_cidrs
      content {
        cidr_block = cidr_blocks.value
      }
    }
  }

  # Nodes run as their own service account with the minimal node role, not as the
  # project's default compute account (editor rights).
  cluster_autoscaling {
    auto_provisioning_defaults {
      service_account = google_service_account.nodes.email
      oauth_scopes    = ["https://www.googleapis.com/auth/cloud-platform"]
    }
  }

  release_channel {
    channel = "REGULAR"
  }
}

# ------------------------------------------------------------------ Cloud SQL

resource "random_password" "db_admin" {
  length  = 40
  special = false
}

resource "random_password" "db" {
  length  = 40
  special = false
}

resource "google_sql_database_instance" "main" {
  name                = "psql-${local.name}-${random_string.suffix.result}"
  database_version    = "POSTGRES_${var.postgres_major}"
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
      # CA mode with the instance's DNS name in the certificate (not its IP): the apps
      # connect by that name (private zone below) and verify it fully (verify-full).
      server_ca_mode = "GOOGLE_MANAGED_CAS_CA"
    }

    # Connection and wait logging for audits and incident analysis.
    database_flags {
      name  = "log_connections"
      value = "on"
    }
    database_flags {
      name  = "log_disconnections"
      value = "on"
    }
    database_flags {
      name  = "log_checkpoints"
      value = "on"
    }
    database_flags {
      name  = "log_lock_waits"
      value = "on"
    }
    database_flags {
      name  = "log_temp_files"
      value = "0"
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

# Administrative login, only for the db-setup job: it creates the database and login of
# every service, commerce included (kubernetes/base/db/setup.sql).
resource "google_sql_user" "admin" {
  name     = "zero7admin"
  instance = google_sql_database_instance.main.name
  password = random_password.db_admin.result
}

# ------------------------------------------------------------------ Cloud Storage (S3-compatible)

resource "google_storage_bucket" "assets" {
  name                        = "zero7-assets-${var.environment}-${random_string.suffix.result}"
  location                    = upper(var.region)
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = local.labels

  versioning {
    enabled = true
  }

  encryption {
    default_kms_key_name = google_kms_crypto_key.assets.id
  }
  depends_on = [google_kms_crypto_key_iam_member.storage]
}

# Customer managed key for the assets bucket (Cloud KMS in the bucket's region, rotated
# every 90 days).
resource "google_kms_key_ring" "main" {
  name       = "zero7-${var.environment}-${random_string.suffix.result}"
  location   = var.region
  depends_on = [google_project_service.apis]
}

resource "google_kms_crypto_key" "assets" {
  name            = "assets"
  key_ring        = google_kms_key_ring.main.id
  rotation_period = "7776000s"
}

data "google_storage_project_service_account" "gcs" {}

resource "google_kms_crypto_key_iam_member" "storage" {
  crypto_key_id = google_kms_crypto_key.assets.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${data.google_storage_project_service_account.gcs.email_address}"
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

# Event bus (ADR-0008); NATS runs in the cluster on every platform.
# One login per service; the map keys are the services.
resource "random_password" "nats" {
  for_each = toset(["commerce", "inventory", "notification", "pos"])
  length   = 48
  special  = false
}

resource "random_password" "inventory_db" {
  length  = 48
  special = false
}

resource "random_password" "notification_db" {
  length  = 48
  special = false
}

resource "random_password" "pos_db" {
  length  = 48
  special = false
}

locals {
  secrets = merge({
    "zero7-db-admin-password"          = random_password.db_admin.result
    "zero7-db-password"                = random_password.db.result
    "zero7-cookie-secret"              = random_password.cookie.result
    "zero7-superadmin-password"        = random_password.superadmin.result
    "zero7-nats-commerce-password"     = random_password.nats["commerce"].result
    "zero7-nats-inventory-password"    = random_password.nats["inventory"].result
    "zero7-nats-notification-password" = random_password.nats["notification"].result
    "zero7-nats-pos-password"          = random_password.nats["pos"].result
    "zero7-inventory-db-password"      = random_password.inventory_db.result
    "zero7-notification-db-password"   = random_password.notification_db.result
    "zero7-pos-db-password"            = random_password.pos_db.result
    "zero7-s3-access-key-id"           = google_storage_hmac_key.assets.access_id
    "zero7-s3-secret-access-key"       = google_storage_hmac_key.assets.secret
    "zero7-db-ca"                      = google_sql_database_instance.main.server_ca_cert[0].cert
    },
    # Optional: only when an SMTP password is given (the presence is not secret).
    nonsensitive(var.smtp_password != null) ? { "zero7-smtp-password" = var.smtp_password } : {},
  )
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

# ------------------------------------------------------------------ Workload Identity for External Secrets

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

# The server certificate names the instance by DNS name; a private zone resolves it to
# the private IP inside the VPC. The name is the instance-level entry for private
# services access (e.g. <id>.<region>.sql-psa.goog); the zone is its parent domain.
locals {
  sql_host = one([
    for d in google_sql_database_instance.main.dns_names : trimsuffix(d.name, ".")
    if d.connection_type == "PRIVATE_SERVICES_ACCESS" && d.dns_scope == "INSTANCE"
  ])
  sql_zone = join(".", slice(split(".", local.sql_host), 1, length(split(".", local.sql_host))))
}

resource "google_dns_managed_zone" "sql" {
  name        = "sql-${local.name}"
  dns_name    = "${local.sql_zone}."
  description = "Cloud SQL instance names (TLS host name verification)"
  visibility  = "private"
  labels      = local.labels

  private_visibility_config {
    networks {
      network_url = google_compute_network.main.id
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_dns_record_set" "sql" {
  managed_zone = google_dns_managed_zone.sql.name
  name         = "${local.sql_host}."
  type         = "A"
  ttl          = 300
  rrdatas      = [google_sql_database_instance.main.private_ip_address]
}

# Stacks created by the old infra/tofu managed the commerce database and login here; the
# db-setup job owns them now. Forget both without dropping the data (tofu/README.md).
removed {
  from = google_sql_database.zero7
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_sql_user.zero7
  lifecycle {
    destroy = false
  }
}
