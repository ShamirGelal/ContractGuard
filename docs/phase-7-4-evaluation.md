# Phase 7.4 consumer impact evaluation

**Historical measurement.** The current `--check` commands verify [Phase 7.5](phase-7-5-evaluation.md). The original [Phase 7.4 results](../tests/impact/oss/phase74.json) remain available for comparison.

**December 18, 2026 · P7.4-20261218-01 · Windows · Node 24.24.0**

On the [12-project replication](consumer-replication.md), recall improved from **39/75 (52%) to 72/75 (96%)**. Eleven of twelve projects reached 90%, up from four. No extra predictions appeared and none of the 54 negative controls were flagged. The changes were developed against these failures. On [16 subsequently tested unseen projects](phase-7-4-independent.md), recall was 30.9%.

## What the analyzer recovered

| Pattern | Phase 7.3 | Phase 7.4 |
| --- | ---: | ---: |
| Octokit calls | 37 / 52 | 52 / 52 |
| Pagination | 1 / 4 | 4 / 4 |
| Indirect response-field reads | 1 / 16 | 14 / 16 |
| Custom HTTP helpers | 0 / 3 | 2 / 3 |

Of the 72 matches, **11 are conditional**. Nine issue-field reads can receive a created issue when the caller selects the creation branch. Two HTTP calls can use the default API origin and native fetch. These count as possible dependencies under the original labeling rules. Excluding conditional evidence would leave 61/75 (81.3%). No branch-dependent field read is classified as a proven guard conflict.

| Repository | Phase 7.3 | Phase 7.4 | What changed |
| --- | ---: | ---: | --- |
| calibreapp/image-actions | 0 / 12 | 11 / 12 | Recognized the constructor from `@octokit/action` |
| villesau/ai-codereviewer | 3 / 4 | 4 / 4 | Resolved `repos.compareCommits` |
| hmarr/auto-approve-action | 2 / 2 | 2 / 2 | Same matches |
| kentaro-m/auto-assign-action | 3 / 3 | 3 / 3 | Same matches |
| MishaKav/pytest-coverage-comment | 7 / 8 | 8 / 8 | Resolved `repos.compareCommits` |
| kentaro-m/auto-assign | 0 / 2 | 2 / 2 | Followed Probot's `Context.octokit` |
| chinthakagodawita/autoupdate | 2 / 2 | 2 / 2 | Same matches |
| Madrapps/jacoco-report | 6 / 7 | 7 / 7 | Resolved `repos.compareCommits` |
| winnin/farol | 0 / 3 | 2 / 3 | Traced a class method to fetch and the initial pagination URL |
| AlexSim93/pull-request-analytics-action | 11 / 21 | 20 / 21 | Traced the conditional creation and update responses |
| afc163/surge-preview | 5 / 5 | 5 / 5 | Same matches |
| borchero/terraform-plan-comment | 0 / 6 | 6 / 6 | Resolved a destructured client typed as `InstanceType<typeof GitHub>` |

### Three remaining misses

- [image-actions](https://github.com/calibreapp/image-actions/blob/66830b91455640a2f36fd66cec124187d8edd297/src/github-commit.ts#L32-L63) calls a throttled callback. The analyzer cannot establish that the higher-order helper preserves the response containing `sha`.
- [farol](https://github.com/winnin/farol/blob/28a309d5605fb1b6f7d6f8fc407303d31f01d0f7/src/github/client.ts#L102-L104) interpolates a repository string into a PATCH URL. Depending on whether it supplies one segment or two, the template fits both a commit-comment route and an issue-comment route. The analyzer reports `ambiguous-binding`.
- [pull-request-analytics-action](https://github.com/AlexSim93/pull-request-analytics-action/blob/2393847d9ed95dbecf321a527f7402aeb3012040/src/createOutput.ts#L112-L126) reads `html_url` through an object inside a mutable array. The analyzer loses the source when values are pushed and then mapped.

## Across 45 repositories

The [pins](../tests/impact/oss/replication-pins.json), [labels](../tests/impact/oss/replication.json), simulated contract changes and scoring rules stayed fixed. The replication reuses the original validation settings, with 92 simulated changes across 58 GitHub operations. The separate run that manually adds the two previously missing SDK sources now returns the same matches.

| Non-overlapping sample | Projects | Phase 7.3 | Phase 7.4 | Controls flagged |
| --- | ---: | ---: | ---: | ---: |
| Reviewed registrations | 15 | 201 / 205 | 201 / 205 | 0 / 84 |
| Earlier holdout | 7 | 30 / 30 | 30 / 30 | 0 / 20 |
| Validation | 11 | 46 / 47 | 47 / 47 | 0 / 34 |
| Replication | 12 | 39 / 75 | 72 / 75 | 0 / 54 |
| Total | 45 | 316 / 357 | 350 / 357 | 0 / 192 |

Site recall was **98.0%**. Mean recall across projects was 96.7%. Of the 45 projects, 43 reached 90%. All 350 predictions matched a label. **44 scans reported partial coverage**, including all 12 replication scans. The measurements concern selected source locations. They cannot establish runtime failures, whole-project coverage or general accuracy on other APIs.

The overlapping diagnostics stay separate from these totals. Pinning the extra local helper files recovered the same 201/205 as the reviewed mappings. Omitting both helper files and mappings still yielded only 147/205 (71.7%). In the original pre-review edition, two predictions are still scored as extras against its historical labels, as described in the [Phase 7.3 evaluation](phase-7-3-evaluation.md).

## Reproduce

Run from the project root with dependencies installed.

```sh
node tests/impact/oss/run.ts --replication --fetch --check --target
node tests/impact/oss/run.ts --validation --fetch --check --target
node tests/impact/oss/run.ts --holdout --fetch --check --target
node tests/impact/oss/run.ts --fetch --check --target
```

Use `--json` to inspect individual sites, conditional counts and coverage gaps. Omit `--fetch` once the pinned files are cached. The remaining editions are `--linked`, `--replication-sdk`, `--initial` and `--sparse`. The sparse edition is expected to fail `--target`. The threshold remains 90% recall, 95% precision and zero flagged controls.

`--check` validates the [Phase 7.4 counts and SHA-256 digests](../tests/impact/oss/phase74.json) of the matched, missed and extra sites. The project arrays contain hit, miss, extra, control and diagnostic counts. The [Phase 7.3 results](../tests/impact/oss/phase73.json) and [original replication results](../tests/impact/oss/replication-results.json) remain available. Use commit `da15480` to rerun the older analyzer.
