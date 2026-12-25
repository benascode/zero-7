variable "subscription_id" {
  type        = string
  description = "Azure subscription ID"
}

variable "environment" {
  type        = string
  description = "staging or prod"
  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be staging or prod."
  }
}

variable "resource_group_name" {
  type        = string
  default     = null
  description = "Existing resource group to deploy into (default: a new rg-zero7-<environment>); destroy keeps it"
}

variable "location" {
  type        = string
  default     = "switzerlandnorth"
  description = "Region; data stays in Switzerland (revDSG)"
}

variable "node_vm_size" {
  type    = string
  default = "Standard_D2s_v5"
}

variable "state_passphrase" {
  type        = string
  sensitive   = true
  description = "Passphrase of the state encryption (at least 16 characters)"
}

variable "postgres_major" {
  description = "PostgreSQL major version of the managed database. 18 is the newest version generally available in Azure Database for PostgreSQL in the Swiss regions; switch to 19 once it is (local and CloudNativePG already run 19)."
  type        = string
  default     = "18"
}

variable "smtp_password" {
  description = "Password of the SMTP relay for outgoing mail (optional; host and user are set in the overlay)"
  type        = string
  default     = null
  sensitive   = true
}

variable "api_allowed_cidrs" {
  description = "Networks (CIDR) allowed to reach the Kubernetes API, e.g. the admins' office. Releases through GitOps (workflow Release) need no API access; only zero7ctl deploy from outside the cluster does."
  type        = list(string)
  validation {
    condition     = length(var.api_allowed_cidrs) > 0 && alltrue([for c in var.api_allowed_cidrs : can(cidrhost(c, 0))])
    error_message = "Give at least one valid CIDR, e.g. 203.0.113.10/32."
  }
}

variable "secret_expiration" {
  description = "Due date of the app secrets in the Key Vault (RFC 3339, in the future, at most a year ahead). Rotate them by then and move the date; Key Vault still serves an expired secret."
  type        = string
  validation {
    condition = can(formatdate("YYYY", var.secret_expiration)) && (
      timecmp(var.secret_expiration, plantimestamp()) > 0 &&
      timecmp(var.secret_expiration, timeadd(plantimestamp(), "8784h")) <= 0
    )
    error_message = "secret_expiration must be an RFC 3339 timestamp in the future and at most a year ahead, e.g. 2027-12-31T00:00:00Z."
  }
}

variable "disk_key_expiration" {
  description = "Expiry of the first version of the node disk key (RFC 3339); later versions rotate yearly and expire after two years."
  type        = string
  default     = "2029-12-31T00:00:00Z"
  validation {
    condition     = can(formatdate("YYYY", var.disk_key_expiration))
    error_message = "disk_key_expiration must be an RFC 3339 timestamp, e.g. 2029-12-31T00:00:00Z."
  }
}

variable "node_disk_encryption" {
  description = "Encrypt the node disks with the project key (disk encryption set). Changing it replaces the AKS cluster: keep false for a cluster created without it."
  type        = bool
  default     = true
}
