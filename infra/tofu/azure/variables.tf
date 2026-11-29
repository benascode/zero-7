variable "subscription_id" {
  type        = string
  description = "Azure-Subscription"
}

variable "environment" {
  type        = string
  description = "staging oder prod"
  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment muss staging oder prod sein."
  }
}

variable "location" {
  type        = string
  default     = "switzerlandnorth"
  description = "Region; Daten bleiben in der Schweiz (revDSG)"
}

variable "node_vm_size" {
  type    = string
  default = "Standard_D2s_v5"
}

variable "state_passphrase" {
  type        = string
  sensitive   = true
  description = "Passphrase für die State-Verschlüsselung (mind. 16 Zeichen)"
}
