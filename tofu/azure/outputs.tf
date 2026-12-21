# Values for kubernetes/overlays/azure
output "cluster_name" {
  value = azurerm_kubernetes_cluster.main.name
}

output "resource_group" {
  value = azurerm_resource_group.main.name
}

output "postgres_fqdn" {
  value = azurerm_postgresql_flexible_server.main.fqdn
}

output "key_vault_uri" {
  value = azurerm_key_vault.main.vault_uri
}

output "eso_client_id" {
  description = "Annotation azure.workload.identity/client-id on the ServiceAccount of the External Secrets Operator"
  value       = azurerm_user_assigned_identity.eso.client_id
}
