terraform {
  required_version = ">= 1.12, < 2.0"
  backend "s3" {}
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.28.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "= 2.7.1"
    }
  }
}

variable "name" {
  type    = string
  default = "contractguard-dev"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{2,21}[a-z0-9]$", var.name))
    error_message = "Use a short lowercase stack name."
  }
}

variable "region" {
  type = string
}
variable "repository" {
  type = string
  validation {
    condition     = can(regex("^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$", var.repository))
    error_message = "Expected owner/repository in GitHub's canonical case."
  }
}
variable "repository_id" {
  type = string
  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.repository_id))
    error_message = "Use the immutable numeric GitHub repository ID."
  }
}
variable "owner_id" {
  type = string
  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.owner_id))
    error_message = "Use the immutable numeric GitHub owner ID."
  }
}
variable "retention_days" {
  type    = number
  default = 30
  validation {
    condition     = var.retention_days >= 14 && var.retention_days <= 365 && floor(var.retention_days) == var.retention_days
    error_message = "Set a whole number of days from 14 through 365."
  }
}
variable "existing_github_provider_arn" {
  type    = string
  default = ""
}
variable "alarm_email" {
  type      = string
  sensitive = true
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { Application = "ContractGuard", Stack = var.name }
  }
}

data "aws_caller_identity" "current" {}
# A pool's existing users must never inherit access to a different repository.
resource "terraform_data" "scope" {
  triggers_replace = [var.repository_id, var.owner_id]
  lifecycle { prevent_destroy = true }
}
locals {
  account = data.aws_caller_identity.current.account_id
  prefix  = "${var.name}-${local.account}-${var.region}"
  folder  = "scans/${var.repository_id}/"
  roles   = toset(["index", "http"])
}

data "archive_file" "lambda" {
  type        = "zip"
  source_dir  = "${path.module}/../../.contractguard/lambda"
  output_path = "${path.module}/../../.contractguard/history.zip"
}

resource "aws_s3_bucket" "reports" {
  bucket = local.prefix
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket_public_access_block" "reports" {
  bucket                  = aws_s3_bucket.reports.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_server_side_encryption_configuration" "reports" {
  bucket = aws_s3_bucket.reports.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}
resource "aws_s3_bucket_versioning" "reports" {
  bucket = aws_s3_bucket.reports.id
  versioning_configuration { status = "Enabled" }
}
resource "aws_s3_bucket_lifecycle_configuration" "reports" {
  depends_on = [aws_s3_bucket_versioning.reports]
  bucket     = aws_s3_bucket.reports.id
  rule {
    id     = "retire-scan-evidence"
    status = "Enabled"
    filter { prefix = local.folder }
    expiration { days = var.retention_days }
    noncurrent_version_expiration { noncurrent_days = 1 }
  }
}
resource "aws_s3_bucket_policy" "reports" {
  bucket = aws_s3_bucket.reports.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny", Principal = "*", Action = "s3:*"
      Resource  = [aws_s3_bucket.reports.arn, "${aws_s3_bucket.reports.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

resource "aws_dynamodb_table" "history" {
  name         = "${var.name}-scans"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "repo"
  range_key    = "id"
  attribute {
    name = "repo"
    type = "S"
  }
  attribute {
    name = "id"
    type = "S"
  }
  ttl {
    attribute_name = "expires"
    enabled        = true
  }
  point_in_time_recovery { enabled = true }
  lifecycle { prevent_destroy = true }
}

resource "aws_sqs_queue" "failed" {
  name                      = "${var.name}-failed"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}
resource "aws_sqs_queue" "index" {
  name                       = "${var.name}-index"
  visibility_timeout_seconds = 360
  message_retention_seconds  = 345600
  sqs_managed_sse_enabled    = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.failed.arn
    maxReceiveCount     = 5
  })
}
resource "aws_sqs_queue_policy" "s3" {
  queue_url = aws_sqs_queue.index.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow", Principal = { Service = "s3.amazonaws.com" }
      Resource = aws_sqs_queue.index.arn, Action = "sqs:SendMessage"
      Condition = {
        ArnEquals    = { "aws:SourceArn" = aws_s3_bucket.reports.arn }
        StringEquals = { "aws:SourceAccount" = local.account }
      }
    }]
  })
}
resource "aws_s3_bucket_notification" "reports" {
  depends_on = [aws_sqs_queue_policy.s3]
  bucket     = aws_s3_bucket.reports.id
  queue {
    queue_arn     = aws_sqs_queue.index.arn
    events        = ["s3:ObjectCreated:Put"]
    filter_prefix = local.folder
    filter_suffix = ".json"
  }
}
resource "aws_lambda_event_source_mapping" "index" {
  event_source_arn        = aws_sqs_queue.index.arn
  function_name           = aws_lambda_alias.live["index"].arn
  batch_size              = 1
  function_response_types = ["ReportBatchItemFailures"]
  scaling_config { maximum_concurrency = 4 }
}

output "history_role" { value = aws_iam_role.writer.arn }
output "repository" { value = var.repository }
output "repository_id" { value = var.repository_id }
output "bucket" { value = aws_s3_bucket.reports.id }
output "region" { value = var.region }
output "pool" { value = aws_cognito_user_pool.readers.id }
output "dashboard" { value = local.dashboard }
output "dead_letter_queue" { value = aws_sqs_queue.failed.id }
output "versions" { value = { for key, fn in aws_lambda_function.app : key => fn.version } }
