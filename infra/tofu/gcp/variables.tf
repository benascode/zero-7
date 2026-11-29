variable "project_id" {
  type        = string
  description = "GCP-Projekt"
}

variable "environment" {
  type        = string
  description = "staging oder prod"
  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment muss staging oder prod sein."
  }
}

variable "region" {
  type        = string
  default     = "europe-west6"
  description = "Zürich; Daten bleiben in der Schweiz (revDSG)"
}

variable "state_passphrase" {
  type        = string
  sensitive   = true
  description = "Passphrase für die State-Verschlüsselung (mind. 16 Zeichen)"
}
