resource "aws_apigatewayv2_api" "dashboard" {
  name          = var.name
  protocol_type = "HTTP"
}

locals {
  dashboard = "${aws_apigatewayv2_api.dashboard.api_endpoint}/"
  issuer    = "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.readers.id}"
  domain    = "https://${aws_cognito_user_pool_domain.readers.domain}.auth.${var.region}.amazoncognito.com"
}

# A pool, client, API and IAM read scope per repository. No public sign-up.
resource "aws_cognito_user_pool" "readers" {
  name                     = "${var.name}-readers"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  admin_create_user_config { allow_admin_create_user_only = true }
  lifecycle { prevent_destroy = true }
}
resource "aws_cognito_user_pool_domain" "readers" {
  domain       = local.prefix
  user_pool_id = aws_cognito_user_pool.readers.id
}
resource "aws_cognito_user_pool_client" "web" {
  name                                 = var.name
  user_pool_id                         = aws_cognito_user_pool.readers.id
  generate_secret                      = false
  supported_identity_providers         = ["COGNITO"]
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid"]
  callback_urls                        = [local.dashboard]
  logout_urls                          = [local.dashboard]
  prevent_user_existence_errors        = "ENABLED"
  access_token_validity                = 1
}
resource "aws_apigatewayv2_authorizer" "readers" {
  api_id           = aws_apigatewayv2_api.dashboard.id
  name             = "readers"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]
  jwt_configuration {
    issuer   = local.issuer
    audience = [aws_cognito_user_pool_client.web.id]
  }
}

resource "aws_cloudwatch_log_group" "app" {
  for_each          = local.roles
  name              = "/aws/lambda/${var.name}-${each.key}"
  retention_in_days = 14
}
resource "aws_lambda_function" "app" {
  for_each         = local.roles
  depends_on       = [aws_iam_role_policy.app]
  function_name    = "${var.name}-${each.key}"
  runtime          = "nodejs24.x"
  handler          = "history/aws.${each.key}"
  filename         = data.archive_file.lambda.output_path
  source_code_hash = data.archive_file.lambda.output_base64sha256
  role             = aws_iam_role.app[each.key].arn
  memory_size      = 1024
  timeout          = each.key == "index" ? 60 : 25
  publish          = true
  environment {
    variables = {
      BUCKET         = aws_s3_bucket.reports.id
      TABLE          = aws_dynamodb_table.history.name
      REPOSITORY     = var.repository
      REPOSITORY_ID  = var.repository_id
      RETENTION_DAYS = tostring(var.retention_days)
      CLIENT_ID      = aws_cognito_user_pool_client.web.id
      ISSUER         = local.issuer
      DOMAIN         = local.domain
    }
  }
}
resource "aws_lambda_alias" "live" {
  for_each         = local.roles
  name             = "live"
  function_name    = aws_lambda_function.app[each.key].function_name
  function_version = aws_lambda_function.app[each.key].version
}
resource "aws_lambda_permission" "gateway" {
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.app["http"].function_name
  qualifier     = aws_lambda_alias.live["http"].name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.dashboard.execution_arn}/*/GET/*"
}
resource "aws_apigatewayv2_integration" "dashboard" {
  api_id                 = aws_apigatewayv2_api.dashboard.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_alias.live["http"].invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
  timeout_milliseconds   = 29000
}
resource "aws_apigatewayv2_route" "assets" {
  for_each  = toset(["/", "/assets/{file}", "/health", "/auth-config.json"])
  api_id    = aws_apigatewayv2_api.dashboard.id
  route_key = "GET ${each.key}"
  target    = "integrations/${aws_apigatewayv2_integration.dashboard.id}"
}
resource "aws_apigatewayv2_route" "reports" {
  for_each             = toset(["/api/scans", "/api/scans/{id}"])
  api_id               = aws_apigatewayv2_api.dashboard.id
  route_key            = "GET ${each.key}"
  target               = "integrations/${aws_apigatewayv2_integration.dashboard.id}"
  authorization_type   = "JWT"
  authorizer_id        = aws_apigatewayv2_authorizer.readers.id
  authorization_scopes = ["openid"]
}
resource "aws_apigatewayv2_stage" "live" {
  api_id      = aws_apigatewayv2_api.dashboard.id
  name        = "$default"
  auto_deploy = true
  default_route_settings {
    throttling_burst_limit = 40
    throttling_rate_limit  = 20
  }
}
