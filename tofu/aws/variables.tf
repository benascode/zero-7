variable "environment" {
  type        = string
  description = "staging or prod"
  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be staging or prod."
  }
}

variable "region" {
  type        = string
  default     = "eu-central-2"
  description = "Zurich region; data stays in Switzerland (revDSG)"
}

variable "state_passphrase" {
  type        = string
  sensitive   = true
  description = "Passphrase of the state encryption (at least 16 characters)"
}

variable "kubernetes_version" {
  description = "EKS minor version. Existing clusters upgrade one minor version per apply (e.g. 1.35 -> 1.36 -> 1.37)."
  type        = string
  default     = "1.37"
}

variable "postgres_major" {
  description = "PostgreSQL major version of the managed database. 18 is the newest version generally available in Amazon RDS; switch to 19 once it is (local and CloudNativePG already run 19)."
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
