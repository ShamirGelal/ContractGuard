# Phase 7.3 consumer recall

Use commit `da15480` to reproduce this historical report. The current benchmark checks the [Phase 7.4 results](phase-7-4-evaluation.md).

**Follow-up.** A [replication on 12 more repositories](consumer-replication.md) found 39 of 75 uses with the same shared registrations as the 11-project validation. The figures below cover only the earlier 33 repositories.

**December 15, 2026 · P7.3-20261215-01 · Windows · Node 24.24.0**

ContractGuard found **277 of 282 labeled uses (98.2% recall)** across 33 repositories with reviewed registrations. Giving each repository equal weight yields 95.3% average recall. **31 of 33 repositories** individually reached 90%. The two exceptions scored 0/2 and 1/2. No prediction hit any of the 138 negative controls.

Registration quality matters. With the original 40 files and no extra mappings, recall stayed at **71.7%**. The analyzer cannot verify the identity of an SDK behind an omitted import. A scanner that guesses from a method name can misattribute unrelated calls.

## What changed

| Evaluation | Previous | Current | Recall | Negative controls | Diagnostics |
| --- | ---: | ---: | ---: | ---: | ---: |
| 15 repositories, 40 files, original registration (`--sparse`) | 147 / 205 | 147 / 205 | 71.7% | 84 | 445 |
| Same files, reviewed import and helper mappings (default) | 147 / 205 before mappings | 201 / 205 | 98.0% | 84 | 440 |
| Same repositories, 45 files with local imports (`--linked`) | 201 / 205 | 201 / 205 | 98.0% | 84 | 447 |
| Previous seven repositories (`--holdout`) | 23 / 30 | 30 / 30 | 100% | 20 | 96 |
| Eleven additional repositories (`--validation`) | 36 / 47 | 46 / 47 | 97.9% | 34 | 88 |

The first three rows share all 205 labels. Only the default, seven-repository and eleven-repository sets contribute to the 33-repository total. Together they had zero extra predictions, so measured precision was 100%. Of these 33 scans, 32 had unresolved areas. Diagnostics can overlap or refer to unrelated code. The analysis identifies potential uses and does not establish live failures.

### Why the original sample improved

- The [SDK source registrations](../tests/impact/oss/registrations.ts) map missing relative imports to specific named exports in five projects. The declarations were reviewed against the [pinned helper files](../tests/impact/oss/support.json). Those mappings account for 47 matches. A trusted HTTP helper in Immich Public Proxy accounts for seven more. **All 54 additional matches on this sample depend on registration changes.**
- In the linked run, `--include-imports` finds all five helper files from the original entry points inside a directory containing only the approved snapshots. The runner checks the resulting pins against the reviewed list and omits the five projects' import overrides. The HTTP helper stays registered. No extra labeled positives are added. The score is unchanged from the [previous linked run](phase-7-2-evaluation.md).
- The previous seven-repository sample now serves as a regression set. The analyzer follows a wrapper with a single possible response after a guard that returns nothing or throws. This recovers [six reads in one client](https://github.com/marocchino/sticky-pull-request-comment/blob/506eb82f12431a6c5ad598c20b294836357fc385/src/comment.ts#L179-L198). Octokit resource methods without the `rest` prefix recover the seventh [call](https://github.com/actions-ecosystem/action-remove-labels/blob/d05162525702062b6bdef750ed8594fc024b3ed7/src/main.ts#L22-L27).

### Eleven additional repositories

The original Phase 7.2 analyzer ran on the [new pins](../tests/impact/oss/validation-pins.json) and [fixed labels](../tests/impact/oss/validation.json) before the tracing changes. Its counts are preserved under `before-validation` in [the results](../tests/impact/oss/phase73.json). The current runner uses the same sites and changes. It recognizes the legacy GitHub constructor, direct Octokit resource paths and a client exposed through an imported holder type. These SDK mappings are shared across projects. No per-repository overrides are used for this set.

| Repository | Previous | Current | Controls | Diagnostics |
| --- | ---: | ---: | ---: | ---: |
| [peter-evans/create-or-update-project-card](https://github.com/peter-evans/create-or-update-project-card/tree/0328ccdce49998763ca888c908c09802fb5772ec) | 7 / 7 | 7 / 7 | 8 | 21 |
| [actions-ecosystem/action-create-comment](https://github.com/actions-ecosystem/action-create-comment/tree/2d454408d85bd2179062b5cdec3ca153dee48096) | 0 / 1 | 1 / 1 | 1 | 2 |
| [actions-ecosystem/action-get-merged-pull-request](https://github.com/actions-ecosystem/action-get-merged-pull-request/tree/136e2f3a66a0d28e8d85094e1042ddbe5abea267) | 0 / 1 | 1 / 1 | 3 | 6 |
| [actions-ecosystem/action-add-assignees](https://github.com/actions-ecosystem/action-add-assignees/tree/a73fcabd82d847c5e7433fcfdd58ef9f7e8a3993) | 0 / 1 | 1 / 1 | 1 | 2 |
| [jwalton/gh-find-current-pr](https://github.com/jwalton/gh-find-current-pr/tree/8adf30db44cd0384087fcff3a04664ad46798646) | 1 / 1 | 1 / 1 | 3 | 10 |
| [thollander/actions-comment-pull-request](https://github.com/thollander/actions-comment-pull-request/tree/e4a76dd2b0a3c2027c3fd84147a67c22ee4c90fa) | 15 / 15 | 15 / 15 | 9 | 12 |
| [xt0rted/pull-request-comment-branch](https://github.com/xt0rted/pull-request-comment-branch/tree/19dc39fb67f585a8c58f5326e493b511320fbe43) | 1 / 1 | 1 / 1 | 2 | 2 |
| [peter-evans/repository-dispatch](https://github.com/peter-evans/repository-dispatch/tree/3a4d3d07cdafaea1f8bf7da965901626f387be2e) | 1 / 1 | 1 / 1 | 0 | 2 |
| [peter-evans/commit-comment](https://github.com/peter-evans/commit-comment/tree/90e09813a5a04230ad5fa1d2a18772f7afc80945) | 11 / 11 | 11 / 11 | 2 | 6 |
| [trilom/file-changes-action](https://github.com/trilom/file-changes-action/tree/a6ca26c14274c33b15e6499323aac178af06ad4b) | 0 / 2 | 1 / 2 | 0 | 3 |
| [JasonEtco/create-an-issue](https://github.com/JasonEtco/create-an-issue/tree/56fdd2d6f960e970fa9d5ca3cf3884b6ba5af477) | 0 / 6 | 6 / 6 | 5 | 22 |

The new set covers 12 selected TypeScript files and 92 simulated changes across 58 GitHub REST operations. It contains 23 method calls, five pagination calls and 19 indirect field reads. One pagination call was missed. The [client uses `compareCommits`](https://github.com/trilom/file-changes-action/blob/a6ca26c14274c33b15e6499323aac178af06ad4b/src/GithubHelper.ts#L87-L95) while the registered method is `compareCommitsWithBasehead`. Dropping the `rest` prefix does not establish equivalence between different method names.

The four other misses are the [two dynamic URLs, error tuple and concurrency limiter](phase-7-2-evaluation.md#what-changed-on-the-original-files). Two dynamic calls account for the 0/2 result in Immich Power Tools. Sites are hand-selected from two API families. The new repositories were inspected to label them and inform SDK support. These measurements cannot establish a 90% production guarantee on unseen APIs or projects.

## Reproduce the results

From the project root, run the following after installing dependencies. Add `--fetch` for a first run or after clearing the cache. Every downloaded file must match its pinned digest. The runner parses source without executing it.

```powershell
node tests/impact/oss/run.ts --check --target
node tests/impact/oss/run.ts --linked --check --target
node tests/impact/oss/run.ts --holdout --check --target
node tests/impact/oss/run.ts --validation --check --target
```

- `--check` compares counts, diagnostics, categories, rules and per-project totals with the saved results. `--target` independently requires at least 90% recall, 95% precision and zero flagged negative controls. It exits with code 1 when any requirement fails, including an undefined score. The thresholds apply to each selected set as a whole.
- `node tests/impact/oss/run.ts --sparse --check --target` reproduces the original incomplete registration. This command **should exit with code 1** because 71.7% is below the recall target. The stored counts still agree.
- `--initial` scores the original 13 projects with the original pre-review labels and current mappings. It found 192 of 194 uses, missed two and reported the two additional model reads described in the [initial audit](open-source-evaluation.md#source-selection-and-scoring).
- `--json` shows locations of hits, misses, extra predictions and unresolved areas. The [consumer guide](consumer-impact.md) explains how to include local imports and register SDKs for your own project.
