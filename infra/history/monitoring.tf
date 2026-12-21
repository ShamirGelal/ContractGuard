resource "aws_sns_topic" "alerts" {
  name = "${var.name}-alerts"
}
resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}
locals {
  alerts = {
    queue_age = {
      namespace  = "AWS/SQS", metric = "ApproximateAgeOfOldestMessage", statistic = "Maximum", threshold = 600
      dimensions = { QueueName = aws_sqs_queue.index.name }
    }
    backlog = {
      namespace  = "AWS/SQS", metric = "ApproximateNumberOfMessagesVisible", statistic = "Maximum", threshold = 50
      dimensions = { QueueName = aws_sqs_queue.index.name }
    }
    dead_letters = {
      namespace  = "AWS/SQS", metric = "ApproximateNumberOfMessagesVisible", statistic = "Maximum", threshold = 0
      dimensions = { QueueName = aws_sqs_queue.failed.name }
    }
    index_errors = {
      namespace  = "AWS/Lambda", metric = "Errors", statistic = "Sum", threshold = 0
      dimensions = { FunctionName = aws_lambda_function.app["index"].function_name }
    }
    api_errors = {
      namespace  = "AWS/ApiGateway", metric = "5xx", statistic = "Sum", threshold = 0
      dimensions = { ApiId = aws_apigatewayv2_api.dashboard.id }
    }
  }
}
resource "aws_cloudwatch_metric_alarm" "history" {
  for_each            = local.alerts
  alarm_name          = "${var.name}-${each.key}"
  metric_name         = each.value.metric
  namespace           = each.value.namespace
  dimensions          = each.value.dimensions
  statistic           = each.value.statistic
  comparison_operator = "GreaterThanThreshold"
  threshold           = each.value.threshold
  evaluation_periods  = 1
  period              = 300
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}
