# zero-7 on Azure (Switzerland North): AKS, PostgreSQL Flexible Server (private),
# Key Vault with all app secrets, Workload Identity for the External Secrets Operator.
# Object storage: SeaweedFS in the cluster (Kustomize overlay "azure").

terraform {
  required_version = ">= 1.13"
  required_providers {
    azurerm = { source = "hashicorp/azurerm", version = "~> 5.16" }
    random  = { source = "hashicorp/random", version = "~> 3.9" }
  }

  # The state holds secrets, so it is always encrypted (OpenTofu feature).
  # Set the passphrase through TF_VAR_state_passphrase; never commit it.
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

  # Remote state: give the storage account with `tofu init -backend-config=...`.
  backend "azurerm" {}
}

provider "azurerm" {
  features {
    key_vault {
      purge_soft_delete_on_destroy = false
    }
  }
  subscription_id = var.subscription_id
}

data "azurerm_client_config" "current" {}

locals {
  name = "z7-${var.environment}"
  tags = { project = "zero-7-platform", environment = var.environment, managedBy = "opentofu" }
}

resource "random_string" "suffix" {
  length  = 5
  upper   = false
  special = false
}

# A new resource group, or an existing one (var.resource_group_name) when the deploy
# principal may not create resource groups; destroy keeps an existing group.
resource "azurerm_resource_group" "main" {
  count    = var.resource_group_name == null ? 1 : 0
  name     = "rg-${local.name}"
  location = var.location
  tags     = local.tags
}

data "azurerm_resource_group" "existing" {
  count = var.resource_group_name == null ? 0 : 1
  name  = var.resource_group_name
}

locals {
  resource_group_name = var.resource_group_name == null ? azurerm_resource_group.main[0].name : data.azurerm_resource_group.existing[0].name
}

# ------------------------------------------------------------------ Network

resource "azurerm_virtual_network" "main" {
  name                = "vnet-${local.name}"
  location            = var.location
  resource_group_name = local.resource_group_name
  address_space       = ["10.40.0.0/16"]
  tags                = local.tags
}

resource "azurerm_subnet" "aks" {
  name                 = "snet-aks"
  resource_group_name  = local.resource_group_name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.40.0.0/20"]
  # External Secrets reads the Key Vault from the cluster through this endpoint.
  service_endpoint {
    service = "Microsoft.KeyVault"
  }
}

resource "azurerm_subnet" "postgres" {
  name                 = "snet-postgres"
  resource_group_name  = local.resource_group_name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = ["10.40.16.0/24"]
  service_endpoint {
    service = "Microsoft.Storage"
  }
  delegation {
    name = "postgres"
    service_delegation {
      name    = "Microsoft.DBforPostgreSQL/flexibleServers"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_private_dns_zone" "postgres" {
  name                = "${local.name}.private.postgres.database.azure.com"
  resource_group_name = local.resource_group_name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "postgres" {
  name                = "link-${local.name}"
  private_dns_zone_id = azurerm_private_dns_zone.postgres.id
  virtual_network_id  = azurerm_virtual_network.main.id
}

# ------------------------------------------------------------------ Kubernetes

resource "azurerm_kubernetes_cluster" "main" {
  name                      = "aks-${local.name}"
  location                  = var.location
  resource_group_name       = local.resource_group_name
  dns_prefix                = local.name
  sku_tier                  = var.environment == "prod" ? "Standard" : "Free"
  automatic_upgrade_channel = "patch"
  node_os_upgrade_channel   = "NodeImage"
  oidc_issuer_enabled       = true
  workload_identity_enabled = true
  local_account_disabled    = true
  azure_policy_enabled      = true
  # OS and data disks of the nodes with the project key (Key Vault, rotated automatically).
  # Changing it replaces the cluster: stacks from the old infra/tofu set node_disk_encryption
  # = false until they move to a new cluster (tofu/README.md).
  disk_encryption_set_id = var.node_disk_encryption ? azurerm_disk_encryption_set.main.id : null
  tags                   = local.tags
  # The disk encryption set must be allowed to use the key before the nodes are created.
  depends_on = [azurerm_role_assignment.des_key]

  api_server_access_profile {
    authorized_ip_ranges = var.api_allowed_cidrs
  }

  default_node_pool {
    name                        = "system"
    vm_size                     = var.node_vm_size
    vnet_subnet_id              = azurerm_subnet.aks.id
    auto_scaling_enabled        = true
    min_count                   = 2
    max_count                   = 4
    temporary_name_for_rotation = "tmp"
    upgrade_settings {
      max_surge = "33%"
    }
  }

  identity {
    type = "SystemAssigned"
  }

  # azurerm 5: node provisioning is explicit; Manual keeps the node pool above.
  node_provisioning_profile {
    mode = "Manual"
  }

  network_profile {
    network_plugin      = "azure"
    network_plugin_mode = "overlay"
    network_data_plane  = "cilium"
    network_policy      = "cilium"
    load_balancer_sku   = "standard"
  }

  azure_active_directory_role_based_access_control {
    azure_rbac_enabled = true
    tenant_id          = data.azurerm_client_config.current.tenant_id
  }
}

# ------------------------------------------------------------------ PostgreSQL

resource "random_password" "db_admin" {
  length  = 40
  special = false
}

resource "random_password" "db" {
  length  = 40
  special = false
}

resource "azurerm_postgresql_flexible_server" "main" {
  name                          = "psql-${local.name}-${random_string.suffix.result}"
  resource_group_name           = local.resource_group_name
  location                      = var.location
  version                       = var.postgres_major
  sku_name                      = var.environment == "prod" ? "B_Standard_B2s" : "B_Standard_B1ms"
  storage_mb                    = 32768
  auto_grow_enabled             = true
  backup_retention_days         = var.environment == "prod" ? 35 : 7
  delegated_subnet_id           = azurerm_subnet.postgres.id
  private_dns_zone_id           = azurerm_private_dns_zone.postgres.id
  public_network_access_enabled = false
  administrator_login           = "zero7admin"
  # Only for the db-setup job, which creates every service's database and login.
  administrator_password = random_password.db_admin.result
  zone                   = "1"
  tags                   = local.tags

  depends_on = [azurerm_private_dns_zone_virtual_network_link.postgres]
}


resource "azurerm_postgresql_flexible_server_configuration" "settings" {
  for_each = {
    require_secure_transport = "on"
    log_connections          = "on"
    log_checkpoints          = "on"
  }
  name      = each.key
  server_id = azurerm_postgresql_flexible_server.main.id
  value     = each.value
}

# ------------------------------------------------------------------ Key Vault + Secrets

resource "azurerm_key_vault" "main" {
  name                       = "kv-${local.name}-${random_string.suffix.result}"
  location                   = var.location
  resource_group_name        = local.resource_group_name
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  purge_protection_enabled   = true
  soft_delete_retention_days = 90
  tags                       = local.tags

  # Only the cluster subnet and the deploy networks; Key Vault wants single addresses
  # without /32.
  network_acls {
    default_action             = "Deny"
    bypass                     = "AzureServices"
    ip_rules                   = [for c in var.api_allowed_cidrs : trimsuffix(c, "/32")]
    virtual_network_subnet_ids = [azurerm_subnet.aks.id]
  }
  # The network rule fails while Azure still updates a subnet of the network
  # (SubnetsNotProvisioned): create the vault after both subnets and the DNS link.
  depends_on = [azurerm_subnet.postgres, azurerm_private_dns_zone_virtual_network_link.postgres]
}

resource "azurerm_role_assignment" "deployer_secrets" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Secrets Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

# ------------------------------------------------------------------ Disk encryption

resource "azurerm_role_assignment" "deployer_keys" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Crypto Officer"
  principal_id         = data.azurerm_client_config.current.object_id
}

resource "azurerm_key_vault_key" "disks" {
  name         = "aks-disks"
  key_vault_id = azurerm_key_vault.main.id
  key_type     = "RSA"
  key_size     = 3072
  key_opts     = ["wrapKey", "unwrapKey"]
  # A new version every year, each valid for two years; the disk encryption set follows the
  # newest version (auto_key_rotation_enabled). The first version expires at
  # var.disk_key_expiration.
  expiration_date = var.disk_key_expiration
  rotation_policy {
    expire_after         = "P2Y"
    notify_before_expiry = "P30D"
    automatic {
      time_after_creation = "P1Y"
    }
  }
  lifecycle {
    ignore_changes = [expiration_date]
  }
  depends_on = [azurerm_role_assignment.deployer_keys]
}

resource "azurerm_disk_encryption_set" "main" {
  name                      = "des-${local.name}"
  location                  = var.location
  resource_group_name       = local.resource_group_name
  key_vault_key_id          = azurerm_key_vault_key.disks.versionless_id
  auto_key_rotation_enabled = true
  tags                      = local.tags
  identity {
    type = "SystemAssigned"
  }
}

resource "azurerm_role_assignment" "des_key" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Crypto Service Encryption User"
  principal_id         = azurerm_disk_encryption_set.main.identity[0].principal_id
}

# The cluster attaches encrypted volumes only when it may read the disk encryption set
# (else every attach fails with diskEncryptionSets/read).
resource "azurerm_role_assignment" "aks_des_reader" {
  count                = var.node_disk_encryption ? 1 : 0
  scope                = azurerm_disk_encryption_set.main.id
  role_definition_name = "Reader"
  principal_id         = azurerm_kubernetes_cluster.main.identity[0].principal_id
}

# Local accounts are off (Azure RBAC): the deploy principal gets the cluster through this
# role; kubectl signs in with kubelogin.
resource "azurerm_role_assignment" "deployer_aks" {
  scope                = azurerm_kubernetes_cluster.main.id
  role_definition_name = "Azure Kubernetes Service RBAC Cluster Admin"
  principal_id         = data.azurerm_client_config.current.object_id
}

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

resource "random_password" "s3_secret" {
  length  = 40
  special = false
}

locals {
  # Same names in every vault (Azure, GCP, AWS, Vault), so the overlays stay interchangeable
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
    "zero7-s3-access-key-id"           = "zero7-${random_string.suffix.result}"
    "zero7-s3-secret-access-key"       = random_password.s3_secret.result
    },
    # Optional: only when an SMTP password is given (the presence is not secret).
    nonsensitive(var.smtp_password != null) ? { "zero7-smtp-password" = var.smtp_password } : {},
  )
}

resource "azurerm_key_vault_secret" "app" {
  for_each        = local.secrets
  name            = each.key
  value           = each.value
  content_type    = "text/plain"
  expiration_date = var.secret_expiration
  key_vault_id    = azurerm_key_vault.main.id
  depends_on      = [azurerm_role_assignment.deployer_secrets]
}

# ------------------------------------------------------------------ Workload Identity for External Secrets

resource "azurerm_user_assigned_identity" "eso" {
  name                = "id-${local.name}-eso"
  location            = var.location
  resource_group_name = local.resource_group_name
  tags                = local.tags
}

resource "azurerm_federated_identity_credential" "eso" {
  name                      = "external-secrets"
  user_assigned_identity_id = azurerm_user_assigned_identity.eso.id
  issuer                    = azurerm_kubernetes_cluster.main.oidc_issuer_url
  subject                   = "system:serviceaccount:external-secrets:external-secrets"
  audience                  = ["api://AzureADTokenExchange"]
}

resource "azurerm_role_assignment" "eso_secrets" {
  scope                = azurerm_key_vault.main.id
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.eso.principal_id
}

moved {
  from = azurerm_postgresql_flexible_server_configuration.tls
  to   = azurerm_postgresql_flexible_server_configuration.settings["require_secure_transport"]
}

# Stacks created by the old infra/tofu managed the commerce database here; the db-setup job
# owns all service databases now. Forget it without dropping the data (tofu/README.md).
removed {
  from = azurerm_postgresql_flexible_server_database.zero7
  lifecycle {
    destroy = false
  }
}
