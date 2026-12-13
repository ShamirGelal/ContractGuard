# ContractGuard pull request checks

**ContractGuard / compatibility** reports whether every monitored old contract is compatible with the proposed head. The check appears on the exact head SHA. Its details link opens the workflow run and the downloadable JSON report.

## Set up the check

1. Use `main` as the trusted default branch. Review the GitHub adapter, workflow files, Node version, configuration, engine and dependency lock together before merging them to `main`. This integration runs from the source tree in this repository.
2. Set the root and entry paths in [contractguard.json](../.github/contractguard.json). Entry paths are relative to the root. The supplied example watches `fixtures/sample/course-v1.openapi.json`. For example, to check two contracts that share local references, use the following configuration.

   ```json
   {
     "root": "contracts",
     "entries": ["catalog/openapi.yaml", "billing/openapi.json"]
   }
   ```

3. Enable GitHub Actions and allow the pinned checkout, setup-node and upload-artifact actions. The jobs use the built-in token. Repository policy must allow reading contents and PR metadata and writing check runs. The scanner receives only read access to contents.
4. Verify a live PR using the cases below. To block merging, require **ContractGuard / compatibility** from GitHub Actions in the rules for `main`. Require branches to be up to date before merging if a base change must immediately invalidate an earlier result. Base pushes schedule asynchronous rescans.

## Which changes get checked

The [event workflow](../.github/workflows/contractguard.yml) handles opened, reopened, synchronized, edited and ready-for-review PRs targeting `main`. A push to `main` discovers open PRs targeting that branch, including after a configuration change. There is no path filter. An unchanged monitored contract still gets an explicit verdict. The matrix supports up to 256 open PRs per base push and reports an error if that limit is exceeded.

The [per-PR workflow](../.github/workflows/contractguard-pr.yml) serializes runs by repository and PR number. It reads the current base tip and head from the GitHub API. It skips closed, retargeted or superseded runs when their base differs from the trusted workflow commit. A proposed configuration change takes effect after it lands on the trusted branch.

Only the trusted workflow revision is checked out. The read-only job installs locked production dependencies with lifecycle scripts disabled. It reads Git trees and blobs from the base repository at both commit IDs, checks blob hashes and writes JSON and YAML data into separate temporary directories. Fork code, scripts and branch names are never executed. If GitHub denies access to a head object, the result is incomplete.

The configuration allows one to eight entry files. Use a dedicated root with portable path segments beginning with a letter, digit or underscore. A snapshot admits at most 64 JSON or YAML files, 1 MiB each and 8 MiB combined, including supporting files. Linked entries, submodules, truncated trees and ambiguous filenames block analysis. Individual comparisons also apply the [parser limits](../README.md#supported-inputs-and-limits).

## Interpret a result

| Situation | Check outcome |
| --- | --- |
| All entries have a complete pass | Success. Review warnings can accompany it. |
| A proven break | Failure. The summary table shows the rule, operation, affected area, previous and new values, and suggested action for up to three findings per contract. |
| Invalid input, unsupported construct, unreadable snapshot or missing entry | Failure with an incomplete result and diagnostic. |
| New monitored contract with no old version | Failure with `first-baseline`. The proposed contract is inspected, and its initial adoption requires review. |
| Removed monitored contract | Failure with `deleted`. |
| PR closed or changed during analysis | Cancel the original check at its original SHA. |
| Scan, upload or summary validation fails | The publisher attempts a failed check and reports an integration error. If GitHub rejects publication, the Actions job fails. |

The versioned `contractguard-report.json` artifact contains the repository and PR identity, base and head SHAs, baseline policy, monitored paths, run ID, attempt and each engine report. Retention is 14 days. The publisher consumes a bounded, separately validated summary from the same run. It verifies check ownership, repository, PR, revision, configuration and run identity. It renders contributor-controlled text as literal data. File annotations give aggregate counts. The JSON artifact carries full evidence.

A stable check identifier covers the repository, PR, head repository, both SHAs, trusted workflow revision and configuration. Duplicate deliveries reconcile the existing check before creation. Transient errors have bounded retries. Rerun **all jobs** after an integration error so the publication attempt matches the scan attempt.

## Optional explanations for same-repository pull requests

The default check uses no AI. After reviewing the [external data policy and limits](explanations.md), a maintainer can save a [Gemini key](https://aistudio.google.com/apikey) as the Actions repository secret `CONTRACTGUARD_GEMINI_KEY` and set the repository variable `CONTRACTGUARD_EXPLAIN` to `true`. The workflow exposes the key as `GEMINI_API_KEY` only to the guidance step. Remove the variable to disable guidance. A contract edit cannot opt in. Forks skip the step, including when a push to `main` triggers a rescan.

The scan first saves the compatibility packet and uploads `contractguard-report.json`. The PR check uses only local evidence and rule-based suggestions. Its internal version 2 packet carries bounded, validated table cells. The check publisher never reads model output.

Open the workflow run from the check details to see [expanded explanations](course-change.md) for up to ten findings. A separate step gets the model key, verifies the prepared repository, revision and run identity, and reads the local report. It has no `GH_TOKEN` environment variable. The workflow summary labels model suggestions and separates provider fixes from consumer migration. The `contractguard-explanations.json` artifact covers every finding with 14-day retention. Match each entry to the original by contract path and finding fingerprint. Both optional steps use `continue-on-error` and a one-minute timeout each.

To verify on GitHub, compare the same PR with the variable off and on. Check for matching decisions and fingerprints, a separate guidance artifact on the enabled run, and a skipped guidance step for fork PRs. A missing key on an enabled same-repository run should show offline advice.

## Verify the integration

Run `npm run test:github` locally after `npm ci`. The suite uses the real parser and comparison engine with simulated GitHub API responses. It checks permissions and action pins, reference-only changes, duplicate deliveries, stale scans, exhausted retries, rejected summaries, and the workflow's stage outputs.

On GitHub, use a test branch and compare the check's head SHA with the latest PR commit. Start each example from the trusted sample contract.

| PR edit | Expected evidence |
| --- | --- |
| Change only the course description | Pass with one of one baseline operations matched. |
| Change the response type of `credits` from `integer` to `string` | Failure with `CG014` on `GET /courses/{courseId}`. |
| Delete the monitored file | Failure with `deleted`. |
| Push a second commit while the first scan runs | The second head gets its own result. A superseded scan cannot publish success to the newer head. |
| Repeat a compatible edit from a fork | The check should appear on the fork PR head. Confirm the scan job used only read permissions. |

Live verification also covers the repository's Actions policy, access to fork Git objects, artifact upload, check visibility, and branch-rule enforcement. Record the run URLs and SHAs before claiming hosted verification.
