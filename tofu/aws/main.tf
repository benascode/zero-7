# zero-7 on AWS (eu-central-2, Zurich): EKS (Auto Mode), RDS for PostgreSQL (private),
# S3 for product images, Secrets Manager. Access without static keys through IRSA.

terraform {
  required_version = ">= 1.13"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.75" }
    random = { source = "hashicorp/random", version = "~> 3.9" }
    http   = { source = "hashicorp/http", version = "~> 3.6" }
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

  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { project = "zero-7-platform", environment = var.environment, managedBy = "opentofu" }
  }
}

locals {
  name = "z7-${var.environment}"
  azs  = ["${var.region}a", "${var.region}b", "${var.region}c"]
}

resource "random_string" "suffix" {
  length  = 5
  upper   = false
  special = false
}

# ------------------------------------------------------------------ Network

module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 6.9"

  name             = "vpc-${local.name}"
  cidr             = "10.40.0.0/16"
  azs              = local.azs
  private_subnets  = ["10.40.0.0/20", "10.40.16.0/20", "10.40.32.0/20"]
  public_subnets   = ["10.40.100.0/24", "10.40.101.0/24", "10.40.102.0/24"]
  database_subnets = ["10.40.200.0/24", "10.40.201.0/24", "10.40.202.0/24"]

  enable_nat_gateway = true
  # Flow logs for incident analysis (rejected and accepted traffic, 30 days).
  enable_flow_log                                 = true
  create_flow_log_cloudwatch_log_group            = true
  create_flow_log_cloudwatch_iam_role             = true
  flow_log_cloudwatch_log_group_retention_in_days = 30
  single_nat_gateway                              = var.environment != "prod"
  create_database_subnet_group                    = true
  create_database_subnet_route_table              = true

  public_subnet_tags  = { "kubernetes.io/role/elb" = 1 }
  private_subnet_tags = { "kubernetes.io/role/internal-elb" = 1 }
}

# ------------------------------------------------------------------ Kubernetes (EKS Auto Mode)

module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 21.30"

  name                                     = "eks-${local.name}"
  kubernetes_version                       = var.kubernetes_version
  endpoint_public_access                   = true
  endpoint_public_access_cidrs             = var.api_allowed_cidrs
  enabled_log_types                        = ["api", "audit", "authenticator", "controllerManager", "scheduler"]
  enable_cluster_creator_admin_permissions = true
  enable_irsa                              = true

  compute_config = {
    enabled    = true
    node_pools = ["general-purpose"]
  }

  vpc_id     = module.vpc.vpc_id
  subnet_ids = module.vpc.private_subnets
}

# ------------------------------------------------------------------ RDS PostgreSQL

resource "random_password" "db_admin" {
  length  = 40
  special = false
}

resource "random_password" "db" {
  length  = 40
  special = false
}

resource "aws_security_group" "db" {
  # AWS reserves the prefix "sg-" for security group ids.
  name        = "${local.name}-db"
  description = "PostgreSQL only from the EKS cluster"
  vpc_id      = module.vpc.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "db_from_eks" {
  description                  = "PostgreSQL from the EKS cluster"
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = module.eks.cluster_primary_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# Renamed from pg16 when the major version became a variable.
moved {
  from = aws_db_parameter_group.pg16
  to   = aws_db_parameter_group.pg
}

resource "aws_db_parameter_group" "pg" {
  name   = "pg${var.postgres_major}-${local.name}"
  family = "postgres${var.postgres_major}"
  # A major upgrade creates the group of the new version first; the old one is removed
  # only after RDS has switched to the new one.
  lifecycle {
    create_before_destroy = true
  }
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
}

resource "aws_db_instance" "main" {
  identifier            = "psql-${local.name}"
  engine                = "postgres"
  engine_version        = var.postgres_major
  instance_class        = var.environment == "prod" ? "db.t4g.small" : "db.t4g.micro"
  allocated_storage     = 20
  max_allocated_storage = 100
  storage_encrypted     = true
  # Administrative login, only for the db-setup job: it creates the database and login of
  # every service, commerce included (kubernetes/base/db/setup.sql).
  username                   = "zero7admin"
  password                   = random_password.db_admin.result
  db_subnet_group_name       = module.vpc.database_subnet_group_name
  vpc_security_group_ids     = [aws_security_group.db.id]
  parameter_group_name       = aws_db_parameter_group.pg.name
  publicly_accessible        = false
  multi_az                   = var.environment == "prod"
  backup_retention_period    = var.environment == "prod" ? 35 : 7
  deletion_protection        = var.environment == "prod"
  skip_final_snapshot        = var.environment != "prod"
  final_snapshot_identifier  = "psql-${local.name}-final"
  auto_minor_version_upgrade = true
  # Major upgrades only when postgres_major is raised on purpose (snapshot first, see README).
  allow_major_version_upgrade     = true
  copy_tags_to_snapshot           = true
  performance_insights_enabled    = true
  performance_insights_kms_key_id = aws_kms_key.main.arn
}

# RDS CA bundle of the region (TLS with full certificate verification)
data "http" "rds_ca" {
  url = "https://truststore.pki.rds.amazonaws.com/${var.region}/${var.region}-bundle.pem"
}

# ------------------------------------------------------------------ S3

resource "aws_s3_bucket" "assets" {
  bucket = "zero7-assets-${var.environment}-${random_string.suffix.result}"
}

resource "aws_s3_bucket_public_access_block" "assets" {
  bucket                  = aws_s3_bucket.assets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "assets" {
  bucket = aws_s3_bucket.assets.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "assets" {
  bucket = aws_s3_bucket.assets.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.main.arn
    }
    # One data key per bucket instead of one KMS call per object (cost).
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_logging" "assets" {
  bucket        = aws_s3_bucket.assets.id
  target_bucket = aws_s3_bucket.logs.id
  target_prefix = "assets/"
}

# Access logs of the assets bucket. No remediation for two checks: S3 server access logging
# only delivers to buckets with SSE-S3 (no KMS key), and the log bucket does not log itself.
#trivy:ignore:AWS-0132
#trivy:ignore:AWS-0089
resource "aws_s3_bucket" "logs" {
  bucket = "zero7-logs-${var.environment}-${random_string.suffix.result}"
}

resource "aws_s3_bucket_public_access_block" "logs" {
  bucket                  = aws_s3_bucket.logs.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "logs" {
  bucket = aws_s3_bucket.logs.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "logs" {
  bucket = aws_s3_bucket.logs.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "logs" {
  bucket = aws_s3_bucket.logs.id
  rule {
    id     = "expire"
    status = "Enabled"
    filter {}
    expiration {
      days = 180
    }
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }
}

data "aws_iam_policy_document" "logs" {
  statement {
    sid       = "S3ServerAccessLogs"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.logs.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["logging.s3.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = [aws_s3_bucket.assets.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "logs" {
  bucket = aws_s3_bucket.logs.id
  policy = data.aws_iam_policy_document.logs.json
}

# ------------------------------------------------------------------ KMS

# Customer managed key for the assets bucket and Performance Insights (yearly rotation).
resource "aws_kms_key" "main" {
  description             = "zero7 ${var.environment}: S3 assets and RDS Performance Insights"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "main" {
  name          = "alias/zero7-${var.environment}"
  target_key_id = aws_kms_key.main.key_id
}

# ------------------------------------------------------------------ Secrets Manager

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
    "zero7-db-ca"                      = data.http.rds_ca.response_body
    },
    # Optional: only when an SMTP password is given (the presence is not secret).
    nonsensitive(var.smtp_password != null) ? { "zero7-smtp-password" = var.smtp_password } : {},
  )
}

resource "aws_secretsmanager_secret" "app" {
  for_each                = nonsensitive(toset(keys(local.secrets)))
  name                    = each.value
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "app" {
  for_each      = aws_secretsmanager_secret.app
  secret_id     = each.value.id
  secret_string = local.secrets[each.key]
}

# ------------------------------------------------------------------ IRSA: API → S3, ESO → Secrets Manager

data "aws_iam_policy_document" "irsa_api" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [module.eks.oidc_provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${module.eks.oidc_provider}:sub"
      values   = ["system:serviceaccount:zero7:zero7-api"]
    }
    condition {
      test     = "StringEquals"
      variable = "${module.eks.oidc_provider}:aud"
      values   = ["sts.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "zero7-api-${var.environment}"
  assume_role_policy = data.aws_iam_policy_document.irsa_api.json
}

data "aws_iam_policy_document" "api_s3" {
  statement {
    actions   = ["s3:ListBucket", "s3:GetBucketLocation"]
    resources = [aws_s3_bucket.assets.arn]
  }
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.assets.arn}/*"]
  }
  # Objects are encrypted with the project key (SSE-KMS).
  statement {
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [aws_kms_key.main.arn]
  }
}

resource "aws_iam_role_policy" "api_s3" {
  name   = "s3-assets"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api_s3.json
}

data "aws_iam_policy_document" "irsa_eso" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [module.eks.oidc_provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "${module.eks.oidc_provider}:sub"
      values   = ["system:serviceaccount:external-secrets:external-secrets"]
    }
  }
}

resource "aws_iam_role" "eso" {
  name               = "zero7-eso-${var.environment}"
  assume_role_policy = data.aws_iam_policy_document.irsa_eso.json
}

data "aws_iam_policy_document" "eso_secrets" {
  statement {
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    resources = [for s in aws_secretsmanager_secret.app : s.arn]
  }
}

resource "aws_iam_role_policy" "eso_secrets" {
  name   = "read-zero7-secrets"
  role   = aws_iam_role.eso.id
  policy = data.aws_iam_policy_document.eso_secrets.json
}
