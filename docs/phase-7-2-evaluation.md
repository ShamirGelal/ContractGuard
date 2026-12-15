# Phase 7.2 consumer tracing evaluation

This is a historical report. See the [Phase 7.3 evaluation](phase-7-3-evaluation.md) for the current registrations and results. Run the current analyzer with `--sparse` to reuse the original 40-file registration.

**December 15, 2026 · P7.2-20261215-01 · Windows · Node 24.24.0**

ContractGuard found **147 of 205 labeled uses** in the original 40 TypeScript files, up from 85. With five extra dependency files and one explicitly registered HTTP helper, it found **201 of 205**. On seven previously untested repositories, it found **23 of 30**. The last result is the most relevant when deciding how much to trust a scan of a new GitHub client.

| Evaluation | Repositories | Files | Matched | Missed | Extra predictions | Recall | Partial scans |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [Phase 7.1 reviewed](open-source-evaluation.md) | 15 | 40 | 85 / 205 | 120 | 0 | 41.5% | 15 |
| Phase 7.2, same files | 15 | 40 | 147 / 205 | 58 | 0 | 71.7% | 14 |
| Phase 7.2, added dependencies and request binding | 15 | 45 | 201 / 205 | 4 | 0 | 98.0% | 14 |
| Phase 7.2, new repositories | 7 | 8 | 23 / 30 | 7 | 0 | 76.7% | 7 |

The first three rows share the same labels. All three had zero hits on 84 negative controls. The seven new repositories had zero hits on 20 controls. Precision was 100% against these reviewed labels. Hand selection, limited snapshots and shared SDK conventions make these poor estimates of production precision. A match establishes a reference to a changed operation or property. It cannot prove a runtime incident.

## What changed on the original files

The [registration](../tests/impact/oss/contracts.ts) now maps GitHub operations to full Octokit methods and trusted package exports. The default run uses the same 15 repositories, commits, 40 files, 91 operations and 122 controlled breaking changes as Phase 7.1. It tests the analyzer and the new mappings together. Calls and response reads are scored separately. The existing 23 Immich model matches are type references, which do not establish a particular call.

| Evidence | Labeled | Phase 7.1 | Phase 7.2 | With dependencies |
| --- | ---: | ---: | ---: | ---: |
| Named SDK calls | 57 | 57 | 57 | 57 |
| Direct response reads | 5 | 5 | 5 | 5 |
| Typed model reads | 23 | 23 | 23 | 23 |
| Octokit methods | 62 | 0 | 35 | 62 |
| Pagination calls | 14 | 0 | 10 | 14 |
| Explicit request route | 1 | 0 | 1 | 1 |
| Indirect response reads | 40 | 0 | 16 | 38 |
| Local HTTP helper calls | 1 | 0 | 0 | 1 |
| Dynamic fetch URLs | 2 | 0 | 0 | 0 |

For example, [actions/checkout](https://github.com/actions/checkout/blob/f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a/src/github-api-helper.ts#L95-L102) now yields evidence for both the SDK call and `response.data.default_branch`. The [Immich CLI](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/packages/cli/src/commands/server-info.ts#L8-L24) yields nine additional field reads from one destructured `Promise.all`.

The expanded run adds [five pinned helper files](../tests/impact/oss/support.json) at the original commits. They define client types or factories used by Labeler, Create Pull Request, Changesets, Dependency Review and Release Drafter. This accounts for 47 additional matches. The remaining seven come from explicitly registering [Immich Public Proxy's request helper](https://github.com/alangrainger/immich-public-proxy/blob/8529715818acca29aa2ad6d4e3228cf6f9c7b692/shared/src/immich/client.ts#L9-L20). That registration assumes its HTTP and JSON semantics. No expected sites were added in the five helper files. Predictions there still count as extras.

The four remaining misses are [two runtime-built URLs](https://github.com/varun-raj/immich-power-tools/blob/718bdeff5d9b6a2f7ab5d3c9ed2e7604440dacc5/src/pages/api/albums/merge.ts#L81-L104), [an error/result tuple](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/packages/cli/src/commands/auth.ts#L22-L28), and [a response crossing a concurrency limiter](https://github.com/peter-evans/create-pull-request/blob/197560e40247a4a511e4a792e6dbcfbcabd37b03/src/github-helper.ts#L357-L364).

## Seven new repositories

I selected eight files in seven additional repositories that use the GitHub REST API. I recorded [their labels](../tests/impact/oss/holdout.json) before running the updated analyzer on them. These projects share the GitHub ecosystem with the development set. They test new codebases, with no evidence about a third API family. This was a hand-labeled evaluation, without independent review or blinding.

| Repository | Matches | Controls | Diagnostics |
| --- | ---: | ---: | ---: |
| [mshick/add-pr-comment](https://github.com/mshick/add-pr-comment/blob/ec328af66588ab8f77cdeb2c264f14aba45bbf59/src/comments.ts) | 4 / 4 | 0 | 3 |
| [marocchino/sticky-pull-request-comment](https://github.com/marocchino/sticky-pull-request-comment/blob/506eb82f12431a6c5ad598c20b294836357fc385/src/main.ts) | 1 / 7 | 9 | 22 |
| [actions-ecosystem/action-add-labels](https://github.com/actions-ecosystem/action-add-labels/blob/1a9c3715c0037e96b97bb38cb4c4b56a1f1d4871/src/main.ts) | 1 / 1 | 1 | 2 |
| [actions-ecosystem/action-remove-labels](https://github.com/actions-ecosystem/action-remove-labels/blob/d05162525702062b6bdef750ed8594fc024b3ed7/src/main.ts#L22-L27) | 0 / 1 | 1 | 2 |
| [tj-actions/changed-files](https://github.com/tj-actions/changed-files/blob/1254cca6ac8b9c3047ba83a11b20c9dd8d9b0572/src/utils.ts#L884-L927) | 4 / 4 | 2 | 57 |
| [peter-evans/create-issue-from-file](https://github.com/peter-evans/create-issue-from-file/blob/317443de07254248210a7c9e4ecd6633ed4822fa/src/main.ts#L60-L99) | 6 / 6 | 5 | 7 |
| [github/issue-labeler](https://github.com/github/issue-labeler/blob/b878e24e95b2ae2b96b385777946d64c60573588/src/main.ts) | 7 / 7 | 2 | 9 |

The analyzer found 16 of 17 SDK methods, the single pagination call and 6 of 12 indirect reads. In [createComment](https://github.com/marocchino/sticky-pull-request-comment/blob/506eb82f12431a6c5ad598c20b294836357fc385/src/comment.ts#L179-L198), the function can return early without a response. The analyzer found the request but missed three pairs of `id` and `node_id` reads in its callers. The other missed call uses `client.issues.removeLabel`. The shared registration maps `rest.issues.removeLabel`. The analyzer requires an exact path. These misses remain in the score.

## Method and reproduction

The [original methodology](open-source-evaluation.md#source-selection-and-scoring) applies. The new set uses a projection of the same GitHub REST schema with 48 operations and 70 controlled changes. The runner verifies every injected finding before tracing it. The [scorer](../tests/impact/oss/score.ts) checks operation, finding, property, category, file, line and column. It counts duplicate and unexpected predictions. Diagnostics include unrelated code and can overlap misses. The default, expanded and new sets produced 445, 447 and 102 diagnostics respectively.

Run from the project root after installing dependencies. The first command checks the original reviewed files. The next two check the expanded and new sets. The last command uses the original 13-project pre-review labels and records 145 matches, 49 misses and the same two additional model reads documented in Phase 7.1.

```powershell
node tests/impact/oss/run.ts --fetch --check
node tests/impact/oss/run.ts --linked --fetch --check
node tests/impact/oss/run.ts --holdout --fetch --check
node tests/impact/oss/run.ts --initial --fetch --check
```

Omit `--fetch` for offline use once cached. Add `--json` for source coordinates and individual misses. The runner verifies hashes against the [original pins](../tests/impact/oss/snapshots.json), extra dependencies and [new repository pins](../tests/impact/oss/holdout-pins.json). It never executes the downloaded code or invokes Gemini. `--check` tests reproducibility against the [Phase 7.2 results](../tests/impact/oss/phase72.json). A passing check means the measured counts agree, even when some usages were missed. The [Phase 7.1 results](../tests/impact/oss/baseline.json) remain unchanged.
