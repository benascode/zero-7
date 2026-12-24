# Values for kubernetes/overlays/gcp
output "project_id" {
  value = var.project_id
}

output "cluster_name" {
  value = google_container_cluster.main.name
}

output "postgres_host" {
  description = "DNS name of the instance (matches its TLS certificate; resolved by the private zone)"
  value       = local.sql_host
}

output "bucket" {
  value = google_storage_bucket.assets.name
}

output "eso_service_account" {
  description = "Annotation iam.gke.io/gcp-service-account on the ServiceAccount of the External Secrets Operator"
  value       = google_service_account.eso.email
}
