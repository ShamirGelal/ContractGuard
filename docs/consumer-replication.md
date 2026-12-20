# Phase 7.3 replication on 12 additional repositories

**Historical results.** Use commit `da15480` to reproduce this report. The [Phase 7.4 evaluation](phase-7-4-evaluation.md) uses the same pinned files and labels with updated tracing. On the current branch `--check` verifies the Phase 7.4 results.

**December 15, 2026 · P7.3-20261215-02 · Windows · Node 24.24.0**

ContractGuard found **39 of 75 labeled uses (52.0% recall)**. Four projects reached 90% recall and four returned no matches at all. The analyzer found only **one of 16 indirect response-field reads**. A clean scan provides little assurance for code that passes an API response through helpers.

The [previous 33 projects](phase-7-3-evaluation.md) yielded 98.2% recall with reviewed registrations. The new projects bring the total to 45. They expose gaps in client recognition and response tracing. The earlier percentage does not generalize to this sample.

## Results

The primary run kept the analyzer, GitHub REST challenges and SDK registrations from the previous 11-project validation. After scoring, a diagnostic run added two shared SDK sources, the `Octokit` constructor from `@octokit/action` and the `octokit` member of Probot's `Context` type. The analyzer and labels stayed fixed. Both runs fell below the 90% recall threshold, which requires 68 of 75 uses.

| Measure | Existing registrations | Two extra SDK sources |
| --- | ---: | ---: |
| Correct predictions | 39 / 75 | 52 / 75 |
| Missed uses | 36 | 23 |
| Recall across sites | 52.0% | 69.3% |
| Mean recall across projects | 58.4% | 74.4% |
| Projects reaching 90% | 4 / 12 | 6 / 12 |
| Precision on labeled sites | 39 / 39 | 52 / 52 |
| Negative controls flagged | 0 / 54 | 0 / 54 |
| Unresolved diagnostics | 185 | 176 |

| Use | Existing registrations | Two extra SDK sources |
| --- | ---: | ---: |
| Octokit method calls | 37 / 52 | 45 / 52 |
| Pagination calls | 1 / 4 | 2 / 4 |
| Custom HTTP wrapper calls | 0 / 3 | 0 / 3 |
| Indirect response-field reads | 1 / 16 | 5 / 16 |

All twelve scans reported partial coverage in both runs. The primary run recorded 88 missing imports and 59 unsupported flows among its 185 diagnostics. Diagnostics can occur outside the labeled sites and multiple diagnostics can affect one use.

## Per-project results

Each link opens the pinned revision. The two score columns show correct predictions divided by labeled uses. Diagnostics refer to the primary run.

| Repository | Files | Existing | Extra SDKs | Controls | Diagnostics |
| --- | ---: | ---: | ---: | ---: | ---: |
| [calibreapp/image-actions](https://github.com/calibreapp/image-actions/tree/66830b91455640a2f36fd66cec124187d8edd297) | 3 | 0 / 12 | 11 / 12 | 4 | 22 |
| [villesau/ai-codereviewer](https://github.com/villesau/ai-codereviewer/tree/a9a064dfa1db8c83f40ef63f6e247fa09c935ed6) | 1 | 3 / 4 | 3 / 4 | 1 | 6 |
| [hmarr/auto-approve-action](https://github.com/hmarr/auto-approve-action/tree/05a696a09d381a5a0d142c755f7eacbb19eb6525) | 1 | 2 / 2 | 2 / 2 | 2 | 4 |
| [kentaro-m/auto-assign-action](https://github.com/kentaro-m/auto-assign-action/tree/6776ca45a3375542b40d20bb6f8eb80ee9624cf7) | 3 | 3 / 3 | 3 / 3 | 3 | 9 |
| [MishaKav/pytest-coverage-comment](https://github.com/MishaKav/pytest-coverage-comment/tree/38c3e0798b1109df8cfeac8eabd2d492c5485f46) | 1 | 7 / 8 | 7 / 8 | 8 | 19 |
| [kentaro-m/auto-assign](https://github.com/kentaro-m/auto-assign/tree/a31f3dea3b3300efec3950ec79e7a495730ea549) | 1 | 0 / 2 | 2 / 2 | 2 | 4 |
| [chinthakagodawita/autoupdate](https://github.com/chinthakagodawita/autoupdate/tree/0707656cd062a3b0cf8fa9b2cda1d1404d74437e) | 1 | 2 / 2 | 2 / 2 | 8 | 7 |
| [Madrapps/jacoco-report](https://github.com/Madrapps/jacoco-report/tree/e479eff67ddcf7b62673507fe303078800920e06) | 1 | 6 / 7 | 6 / 7 | 9 | 25 |
| [winnin/farol](https://github.com/winnin/farol/tree/28a309d5605fb1b6f7d6f8fc407303d31f01d0f7) | 1 | 0 / 3 | 0 / 3 | 0 | 1 |
| [AlexSim93/pull-request-analytics-action](https://github.com/AlexSim93/pull-request-analytics-action/tree/2393847d9ed95dbecf321a527f7402aeb3012040) | 10 | 11 / 21 | 11 / 21 | 2 | 46 |
| [afc163/surge-preview](https://github.com/afc163/surge-preview/tree/121c0d4aa75baa5d70a6580c9e82aef561110bb1) | 3 | 5 / 5 | 5 / 5 | 7 | 26 |
| [borchero/terraform-plan-comment](https://github.com/borchero/terraform-plan-comment/tree/19cceabd2371b509b51760bdc5116dbedc940d7b) | 1 | 0 / 6 | 0 / 6 | 8 | 16 |

## Where the 36 misses came from

- **13 recovered by registration.** Declaring `@octokit/action` recovered 11 uses in image-actions. Declaring [Probot's client](https://github.com/kentaro-m/auto-assign/blob/a31f3dea3b3300efec3950ec79e7a495730ea549/src/handler.ts#L78-L94) recovered two in auto-assign. Only these two projects changed scores.
- **10 reads in pull-request-analytics-action.** A [helper](https://github.com/AlexSim93/pull-request-analytics-action/blob/2393847d9ed95dbecf321a527f7402aeb3012040/src/requests/createIssue.ts#L22-L47) returns either an updated issue or a created issue. Nine [reads of `number` and `html_url`](https://github.com/AlexSim93/pull-request-analytics-action/blob/2393847d9ed95dbecf321a527f7402aeb3012040/src/createOutput.ts#L24-L126) can depend on issue creation when the user selects `new-issue`. Another read accesses a comment response after it has been stored in an array. The labels measure possible dependencies, including those that require a specific option.
- **Six calls in terraform-plan-comment.** The client comes from a [destructured parameter typed with `InstanceType<typeof GitHub>`](https://github.com/borchero/terraform-plan-comment/blob/19cceabd2371b509b51760bdc5116dbedc940d7b/src/comment.ts#L136-L155). The analyzer could not establish its SDK identity, missing four ordinary calls and two paginations.
- **Three method aliases.** [ai-codereviewer](https://github.com/villesau/ai-codereviewer/blob/a9a064dfa1db8c83f40ef63f6e247fa09c935ed6/src/main.ts#L201), [pytest-coverage-comment](https://github.com/MishaKav/pytest-coverage-comment/blob/38c3e0798b1109df8cfeac8eabd2d492c5485f46/src/index.ts#L771) and [jacoco-report](https://github.com/Madrapps/jacoco-report/blob/e479eff67ddcf7b62673507fe303078800920e06/src/action.ts#L278) use `compareCommits`. The existing SDK mapping lists `compareCommitsWithBasehead`.
- **Three custom requests in farol.** The [HTTP client](https://github.com/winnin/farol/blob/28a309d5605fb1b6f7d6f8fc407303d31f01d0f7/src/github/client.ts#L85-L103) passes a verb and a constructed URL to `this.request`. The shared SDK registrations do not resolve this wrapper.
- **One throttled callback in image-actions.** Even after recognizing the SDK call, ContractGuard could not trace [`blob.data.sha` through the throttle helper](https://github.com/calibreapp/image-actions/blob/66830b91455640a2f36fd66cec124187d8edd297/src/github-commit.ts#L32-L63).

The two extra registrations still leave a gap of 16 uses to reach the target. The branching wrapper and the destructured parameter account for 16 misses together. Treat this sample as regression data for future changes and test any improvement on fresh projects.

## Method and scope

The GitHub search used `topic:github-actions pull request language:TypeScript stars:>30` in descending star order. Selection excluded forks, previous repositories, projects without a declared open-source license and projects larger than 9,000 KB by GitHub's size field. The first 12 eligible projects with calls to covered operations were included. They are a targeted sample of TypeScript GitHub clients. Generalization to other clients and APIs remains untested.

The [manifest](../tests/impact/oss/replication-pins.json) pins 23 labeled files and four supporting files by commit and SHA-256. The [manual labels](../tests/impact/oss/replication.json) were frozen before scoring. Their SHA-256 with LF line endings is `caa97105a5b159ad9d41f225e3ce1606ad4b10ee135c2f27a47a9b742757d343`. The labels have not been independently audited.

The benchmark applies 92 simulated contract changes across 58 GitHub REST operations. A match requires the correct source location, operation and field where applicable. All unmatched predictions count against precision, including predictions in supporting files. The sample measures selected source locations. It cannot establish whole-repository coverage or prove a runtime failure. The benchmark does not execute third-party code or send source to Gemini.

## Reproduce

Run from the project root after installing dependencies.

```sh
node tests/impact/oss/run.ts --replication --fetch --check
node tests/impact/oss/run.ts --replication-sdk --check
```

The first command downloads missing files and verifies their hashes. Both editions share the cache. Omit `--fetch` for offline reruns and add `--json` for site-level predictions, misses and unresolved diagnostics. Both editions reproduced byte-for-byte on rerun. The earlier `--validation --check --target` run still found 46 of 47 uses.

`--check` compares against the [saved results](../tests/impact/oss/replication-results.json). Each project array records hits, misses, extras, controls and unresolved diagnostics in that order. Adding `--target` intentionally exits with status 1 for either new edition because recall falls below 90%. The other requirements are at least 95% precision and zero flagged controls.
