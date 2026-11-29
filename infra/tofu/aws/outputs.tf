# Werte für deploy/k8s/overlays/aws
output "cluster_name" {
  value = module.eks.cluster_name
}

output "postgres_host" {
  value = aws_db_instance.main.address
}

output "bucket" {
  value = aws_s3_bucket.assets.bucket
}

output "api_role_arn" {
  description = "Annotation eks.amazonaws.com/role-arn am ServiceAccount zero7-api"
  value       = aws_iam_role.api.arn
}

output "eso_role_arn" {
  description = "Annotation eks.amazonaws.com/role-arn am ServiceAccount des External Secrets Operator"
  value       = aws_iam_role.eso.arn
}
