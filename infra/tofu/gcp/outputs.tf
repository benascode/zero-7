# Werte für deploy/k8s/overlays/gcp
output "project_id" {
  value = var.project_id
}

output "cluster_name" {
  value = google_container_cluster.main.name
}

output "postgres_host" {
  value = google_sql_database_instance.main.private_ip_address
}

output "bucket" {
  value = google_storage_bucket.assets.name
}

output "eso_service_account" {
  description = "Annotation iam.gke.io/gcp-service-account am ServiceAccount des External Secrets Operator"
  value       = google_service_account.eso.email
}
