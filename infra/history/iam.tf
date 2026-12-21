resource "aws_iam_openid_connect_provider" "github" {
  count          = var.existing_github_provider_arn == "" ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

locals {
  github_provider = var.existing_github_provider_arn == "" ? aws_iam_openid_connect_provider.github[0].arn : var.existing_github_provider_arn
  owner           = split("/", var.repository)[0]
  repo            = split("/", var.repository)[1]
  subject         = "repo:${local.owner}@${var.owner_id}/${local.repo}@${var.repository_id}:environment:contractguard-history"
}

resource "aws_iam_role" "writer" {
  name = "${var.name}-github-writer"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Principal = { Federated = local.github_provider }
      Action = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud"           = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:repository_id" = var.repository_id
          "token.actions.githubusercontent.com:ref"           = "refs/heads/main"
          "token.actions.githubusercontent.com:sub" = [
            local.subject, "repo:${var.repository}:environment:contractguard-history"
          ]
        }
        StringLike = {
          "token.actions.githubusercontent.com:job_workflow_ref" = "${var.repository}/.github/workflows/contractguard-pr.yml@*"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "writer" {
  role = aws_iam_role.writer.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow", Action = "s3:PutObject"
      Resource  = "${aws_s3_bucket.reports.arn}/${local.folder}*.json"
      Condition = { StringEquals = { "s3:if-none-match" = "*" } }
    }]
  })
}

resource "aws_iam_role" "app" {
  for_each = local.roles
  name     = "${var.name}-${each.key}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "app" {
  for_each = local.roles
  role     = aws_iam_role.app[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.app[each.key].arn}:*"
      },
      {
        Effect   = "Allow", Action = "s3:GetObject"
        Resource = "${aws_s3_bucket.reports.arn}/${local.folder}*.json"
      },
      {
        Effect    = "Allow"
        Action    = each.key == "index" ? ["dynamodb:PutItem"] : ["dynamodb:Query", "dynamodb:GetItem"]
        Resource  = aws_dynamodb_table.history.arn
        Condition = { "ForAllValues:StringEquals" = { "dynamodb:LeadingKeys" = [var.repository_id] } }
      }
      ], each.key == "index" ? [{
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = aws_sqs_queue.index.arn
    }] : [])
  })
}
