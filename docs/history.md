# Automatic pull request history

The hosted dashboard starts empty. After setup, each GitHub Actions scan for a PR targeting `main` adds one entry per monitored contract. Each row links to its PR revision and exact Actions run attempt. Opening the local demo still shows the labeled fixture timeline.

## How it works

1. The existing workflow reads the base and head revisions as data. It scans PRs on open, reopen, synchronize, ready for review and edit. A push to `main` also rechecks open PRs against the updated base. The trusted configuration in `.github/contractguard.json` currently tracks `fixtures/sample/course-v1.openapi.json`.
2. The scanner records the completion time and archives its report. Publication of the compatibility check and storage run independently. The history job downloads the artifact by ID and verifies the prepared target, paths and run. Matching optional guidance can accompany a finding. A scan job failure before report upload produces an explicit error record.
3. A separate GitHub OIDC role has conditional S3 creation permission for one repository prefix. It cannot list or read reports, update the index, deploy code or publish checks. No AWS credentials are given to PR code, the scanner or the publisher.
4. S3 sends object notifications through SQS. An indexing Lambda validates each object, then conditionally inserts its summary into DynamoDB. Duplicate notifications preserve the original row and expiry time. A new scan attempt is distinct. The identity includes timestamp, run, attempt, PR number and contract index, including when several PRs share a matrix run.
5. API Gateway and a second Lambda serve React, the sign-in configuration and the read-only API. A dedicated invite-only Cognito pool grants access to one repository. The client uses authorization code flow with PKCE. The gateway checks JWTs and the handler requires the expected issuer, access-token type and client. The repository scope is configured on the server.

A scan is evidence for a specific revision. It does not establish that a check was subsequently published or a PR merged. A newer push may supersede a result. Events cancelled before scanning, inactive targets, failed preparation, failed delivery and events GitHub never schedules can leave gaps. There is no retroactive import of past Actions runs.

## First deployment from PowerShell

Use a trusted checkout with Node 24.x, Terraform 1.13.5, AWS CLI v2 and GitHub CLI. The AWS identity needs permission to provision the resources under `infra/history`. GitHub activation needs repository variable write permission. Check the selected AWS account and GitHub repository before proceeding. AWS resources can incur charges. Set a billing alert for your account before enabling the stack.

```powershell
aws sts get-caller-identity
gh auth status
gh api repos/ShamirGelal/ContractGuard --jq '{name: .full_name, repository_id: .id, owner_id: .owner.id}'
npm.cmd ci
npm.cmd test
npm.cmd run build:history
```

Use one stack and one state key per environment and repository. Check the project region with `aws configure get region` and confirm it in AWS Settings. For accounts restricted to one region, select that region for both the Terraform backend and application. This example uses Ohio (`us-east-2`). An existing private, encrypted, versioned state bucket in the deployment region is suitable. For a new state bucket, choose a globally unique name and run the following once. Use a separate bucket for state so report expiry never affects Terraform.

```powershell
$region = 'us-east-2'
$state = 'replace-with-your-unique-state-bucket'
$location = @()
if ($region -ne 'us-east-1') {
    $location = @('--create-bucket-configuration', "LocationConstraint=$region")
}
aws s3api create-bucket --bucket $state --region $region @location
if ($LASTEXITCODE -ne 0) { throw 'State bucket creation failed.' }
aws s3api put-public-access-block --bucket $state --public-access-block-configuration 'BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true'
if ($LASTEXITCODE -ne 0) { throw 'Check public access protection before continuing.' }
aws s3api put-bucket-versioning --bucket $state --versioning-configuration Status=Enabled
if ($LASTEXITCODE -ne 0) { throw 'Check state bucket versioning before continuing.' }
```

Restrict state and lock access to the operators and deployment role. For other regions use the corresponding S3 location constraint. In `infra/history`, copy `backend.tfbackend.example` to `backend.tfbackend` and `terraform.tfvars.example` to `terraform.tfvars`. Fill in the bucket, state key, region, repository, IDs and alarm email. If the account already has the GitHub OIDC provider, set `existing_github_provider_arn` to its ARN. Keep the same setting on subsequent deployments. The default retention is 30 days.

```powershell
terraform -chdir=infra/history init -backend-config=backend.tfbackend
terraform -chdir=infra/history validate
terraform -chdir=infra/history plan -out=dev.tfplan
```

Review the account, IAM scope, region, data retention and resources in the plan. Keep the generated provider lock file under version control. The following commands create resources and invite the specified viewer. Use an email address authorized to read all the repository's scan evidence.

```powershell
terraform -chdir=infra/history apply dev.tfplan
$pool = terraform -chdir=infra/history output -raw pool
$region = terraform -chdir=infra/history output -raw region
$email = 'replace-with-your-viewer-email'
aws cognito-idp admin-create-user --region $region --user-pool-id $pool --username $email --user-attributes "Name=email,Value=$email" --desired-delivery-mediums EMAIL
terraform -chdir=infra/history output -raw dashboard
```

Confirm the SNS email subscription. Open the dashboard URL and complete the Cognito invitation. Membership is administered separately from GitHub. Disable departed users in this pool and revoke their sessions. Already issued tokens can remain valid until expiry. Do not reuse a pool for a different repository.

## Activate the GitHub connection

Review and merge the changes into the protected default branch. In GitHub Settings → Environments create `contractguard-history` restricted to `main`. Automatic archiving needs this environment to run without a per-PR approval. Limit who can change the default branch, workflow and repository settings.

```powershell
npm.cmd run activate:history
npm.cmd run activate:history -- --enable
```

The first command checks the GitHub repository ID, the deployed health endpoint and denial of anonymous API access. The second repeats those checks and writes three **repository** variables from Terraform outputs. The role variable enables the workflow job and is written last.

| Repository variable | Terraform output |
| --- | --- |
| `CONTRACTGUARD_REGION` | `region` |
| `CONTRACTGUARD_BUCKET` | `bucket` |
| `CONTRACTGUARD_HISTORY_ROLE` | `history_role` |

No long-lived AWS access keys belong in GitHub. The writer trust policy accepts GitHub's legacy and immutable environment subjects and restricts the repository ID, branch, reusable workflow and audience. Custom OIDC subjects require a corresponding reviewed trust adjustment.

### Live acceptance test

1. Open a PR targeting `main` with an unchanged contract. Confirm the **history** job and the compatibility check succeed. Match the dashboard PR number, full head SHA and Actions attempt.
2. On the test branch, change the response type of `credits` in the monitored course contract from integer to string. Push another commit. Expect a failing compatibility check and a new history row with `CG014`. The previous row should remain. Close the test PR without merging.
3. Verify that a fork PR is recorded without executing fork code, an unauthorized session cannot retrieve list or detail data, and disabling optional advice preserves the same decision. Record the run URLs and deployed Lambda versions before calling deployment verified.

## API and limits

| Request | Behavior |
| --- | --- |
| `GET /health` | Public process health. It does not test storage. |
| `GET /auth-config.json` | Public Cognito client ID and domain. |
| `GET /api/scans?cursor=…` | Bearer access token required. Up to 100 summaries, newest first, plus the next opaque cursor when present. |
| `GET /api/scans/{id}?part=0` | Checks index membership and expiry. Returns binary JSON bytes, up to 3 MiB per part, with `x-report-parts`. Join all parts before UTF-8 decoding. |

The hosted list refreshes every minute on the visible first page. Loading older results extends the set used by charts and filters. Refresh resets it to the newest batch. The UI labels truncated history. A private browser import temporarily replaces the displayed data in that tab. It never writes to AWS.

Each stored report is capped at 32 MiB. The uploader accepts up to 128 MiB of workflow artifacts per scan. API requests deny expired rows even while cleanup is pending. S3 lifecycle, noncurrent versions and DynamoDB backup retention can outlast the visible history. Existing row TTLs do not extend when the configured window increases.

## Delivery and operations

The **ContractGuard history deployment** workflow tests, builds and validates Terraform on relevant pushes to `main`. A manual dispatch with **apply** selected can release the tested bundle after approval in the separate `contractguard-deploy` environment. Restrict this environment to `main` and require reviewers. Automatic PR history needs no deploy role after the first manual installation.

For optional CI deployment, provide a separate short-lived OIDC deployment role restricted to the deployment environment, repository ID and trusted branch. Scope it to the stack resources, its state and lock. Do not reuse the report writer. Configure the following settings to match the reviewed local plan.

- Repository variable `CONTRACTGUARD_REGION` and deployment environment variables `CONTRACTGUARD_STACK`, `CONTRACTGUARD_DEPLOY_ROLE`, `CONTRACTGUARD_STATE_BUCKET` and `CONTRACTGUARD_STATE_KEY`.
- Set `CONTRACTGUARD_OIDC_PROVIDER` only when the provider is managed externally. Set `CONTRACTGUARD_RETENTION_DAYS` for a nondefault retention.
- Set the environment secret `CONTRACTGUARD_ALARM_EMAIL`. Repository and owner IDs come from GitHub. The release rejects planned deletions and checks health and anonymous denial afterward.

**Failure recovery.** Check GitHub Actions for upload and publication failures. Rerun a failed history job while its artifact is available, or rerun the scan to capture a new attempt. The dashboard can lag during queue processing. CloudWatch alarms cover backlog, age, dead letters, index Lambda errors and API 5xx responses. Logs are retained for 14 days. After fixing an indexer failure, redrive failed messages from the dead-letter queue to the source queue. Duplicate S3 notifications are safe to replay.

**Rollback.** Record `terraform -chdir=infra/history output versions` before releasing. Repoint the affected function's `live` alias to its last working version with `aws lambda update-alias --function-name <stack>-http --name live --function-version <version>` or use `<stack>-index`. Verify health, authentication, a known scan and queue drain. Revert the application change and apply a reviewed Terraform plan to reconcile drift. For data recovery, restore DynamoDB point-in-time backups to a separate table, check the S3 objects and review a cutover plan. Restore object versions only after checking the retention policy.

**Stop or remove.** Remove the repository variable `CONTRACTGUARD_HISTORY_ROLE` first. Drain queues and preserve any required reports. The report bucket, index, user pool and repository scope have destruction guards. A permanent teardown requires a separately reviewed change removing those guards, handling every retained object version, and reviewing a destroy plan. Leave shared identity providers and the state bucket intact.

## Local verification

`npm run test:history` uses actual comparison reports and simulated AWS storage. `npm run build:history` produces the React bundle and Lambda package directory. With Chrome and Playwright available, `node apps/history/browser-smoke.ts` tests the hosted login redirect, empty history, a new PR, findings and the Actions link using local stand-ins. Neither test creates resources or proves live delivery.

Implementation references include [GitHub OIDC claims](https://docs.github.com/en/actions/reference/security/oidc), [AWS IAM condition keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html), [S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html), [SQS and Lambda](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html), [API Gateway JWT authorization](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html) and [Terraform S3 state locking](https://developer.hashicorp.com/terraform/language/backend/s3).
