# Phase 7.4 evaluation on 16 previously unseen repositories

**Historical measurement.** The current `--independent` command evaluates [Phase 7.5](phase-7-5-evaluation.md) on these same projects. The paired results below describe the original run before these projects informed development. The `--independent-73` command still runs the earlier baseline.

**December 18, 2026 · P7.4-20261218-02 · Windows · Node 24.24.0**

**Phase 7.4 recovered nine additional uses, but recall reached only 30.9%.** The 90% recall target did not hold on new projects. The earlier [96% result](phase-7-4-evaluation.md) was measured on the 12 projects used to develop the changes. Both versions below ran on the same 16 fresh projects, with the same labels, API changes and registration inputs.

| Measure | Phase 7.3 | Phase 7.4 |
| --- | ---: | ---: |
| Correct predictions | 34 / 139 | 43 / 139 |
| Missed uses | 105 | 96 |
| Recall across sites | 24.5% | 30.9% |
| Mean recall with equal weight per repository | 44.3% | 58.5% |
| Projects reaching 90% recall | 6 / 16 | 9 / 16 |
| Measured precision | 34 / 34 | 43 / 43 |
| Negative controls flagged | 0 / 71 | 0 / 71 |
| Scans reporting partial coverage | 16 / 16 | 16 / 16 |

Phase 7.4 gained **6.5 percentage points** of recall, calculated before rounding. It retained all 34 earlier hits. Four projects improved and twelve stayed unchanged. Nine projects had every labeled site found, five had no matches, and the remaining two scored 4/12 and 1/34. No Phase 7.4 match was marked conditional. The 43 predictions are too few to establish certainty about precision in other projects.

## What transferred

| Site type | Phase 7.3 | Phase 7.4 |
| --- | ---: | ---: |
| Octokit method calls | 26 / 86 | 35 / 86 |
| Octokit pagination | 2 / 2 | 2 / 2 |
| Octokit route-string request | 1 / 1 | 1 / 1 |
| Custom HTTP requests | 0 / 21 | 0 / 21 |
| Response-field reads | 5 / 29 | 5 / 29 |

Eight new hits used Probot's typed `Context.octokit` member. They appeared in [ohmyzsh-bot](https://github.com/ohmyzsh/ohmyzsh-bot/blob/138d794d184c5fcd6967cb22bdf171cbc8a3a1d5/src/actions/assign.ts#L1-L25), [autoapproval](https://github.com/dkhmelenko/autoapproval/blob/862ae996e463bb8bcbcbf5db5a1e1fc753e36b7f/src/index.ts#L88-L95) and [trop](https://github.com/electron/trop/blob/74e802476ff86332eaa59244bc25ed5cb0b6158f/src/index.ts#L237-L258). The ninth was the [`compareCommits` method alias](https://github.com/mi-kas/kover-report/blob/64cdb5b4dd1a890ab40a889fc4d83c8cd863c75a/src/action.ts#L342-L351). The benchmark provides no evidence of an increase in response-field recall. It does not isolate the individual effects of conditional returns and destructured parameters.

The ten pull-request tools improved from 34/80 to 35/80. The six Probot projects improved from 0/59 to 8/59. Two large projects account for 62 of the 96 misses. As a sensitivity check, removing those two from the calculation leaves **42/76 (55.3%)**. Both remain in the primary score.

## Results by repository

Each link opens the pinned revision. Scores count exact source sites. The final column counts Phase 7.4 diagnostics, which may overlap or concern code outside the labeled sites.

| Project | Phase 7.3 | Phase 7.4 | Recall | Controls | Diagnostics |
| --- | ---: | ---: | ---: | ---: | ---: |
| [mattallty/jest-github-action](https://github.com/mattallty/jest-github-action/tree/12c8c9a48ae4543fdcf5faa4d126e922d69783a8) | 3 / 3 | 3 / 3 | 100.0% | 5 | 20 |
| [8BitJonny/gh-get-current-pr](https://github.com/8BitJonny/gh-get-current-pr/tree/4056877062a1f3b624d5d4c2bedefa9cf51435c9) | 1 / 1 | 1 / 1 | 100.0% | 1 | 2 |
| [bts-io/codehawk](https://github.com/bts-io/codehawk/tree/9f67bff5aba2dac09d4b7472802927261a475244) | 0 / 29 | 0 / 29 | 0.0% | 7 | 26 |
| [peaceiris/actions-label-commenter](https://github.com/peaceiris/actions-label-commenter/tree/9eaa922047ef83b6e32eb43a044d61eb01258f65) | 4 / 4 | 4 / 4 | 100.0% | 8 | 51 |
| [codician-team/diffinery](https://github.com/codician-team/diffinery/tree/bbfcbd52a52ee2bee36e0afb24e2c0f9d41dc7e4) | 0 / 8 | 0 / 8 | 0.0% | 6 | 44 |
| [daun/playwright-report-summary](https://github.com/daun/playwright-report-summary/tree/68d4a2acf2eeb8e9b9168a8d92ba6b5d7e83ff77) | 4 / 4 | 4 / 4 | 100.0% | 1 | 1 |
| [mi-kas/kover-report](https://github.com/mi-kas/kover-report/tree/64cdb5b4dd1a890ab40a889fc4d83c8cd863c75a) | 3 / 4 | 4 / 4 | 100.0% | 4 | 14 |
| [antongulin/robin](https://github.com/antongulin/robin/tree/7405b1eee45c3f0c94aab5c71a0c82d2405a09c3) | 4 / 12 | 4 / 12 | 33.3% | 6 | 67 |
| [carloscastrojumo/github-cherry-pick-action](https://github.com/carloscastrojumo/github-cherry-pick-action/tree/2485b821b940dd9446744771fa1a6da7ee1e2d08) | 9 / 9 | 9 / 9 | 100.0% | 4 | 9 |
| [lerebear/sizeup-action](https://github.com/lerebear/sizeup-action/tree/b431898203fa5533d723d8cbd879d83941910eb0) | 6 / 6 | 6 / 6 | 100.0% | 7 | 16 |
| [wei/pull](https://github.com/wei/pull/tree/197574c0f0d1f547598f015952c564bd3a331816) | 0 / 12 | 0 / 12 | 0.0% | 5 | 14 |
| [electron/trop](https://github.com/electron/trop/tree/74e802476ff86332eaa59244bc25ed5cb0b6158f) | 0 / 34 | 1 / 34 | 2.9% | 9 | 86 |
| [ohmyzsh/ohmyzsh-bot](https://github.com/ohmyzsh/ohmyzsh-bot/tree/138d794d184c5fcd6967cb22bdf171cbc8a3a1d5) | 0 / 6 | 6 / 6 | 100.0% | 3 | 15 |
| [offu/close-issue-app](https://github.com/offu/close-issue-app/tree/4e44a29391ca3db893697197cc1a0977c44b070e) | 0 / 4 | 0 / 4 | 0.0% | 2 | 4 |
| [dkhmelenko/autoapproval](https://github.com/dkhmelenko/autoapproval/tree/862ae996e463bb8bcbcbf5db5a1e1fc753e36b7f) | 0 / 1 | 1 / 1 | 100.0% | 2 | 16 |
| [skywarth/darkest-PR](https://github.com/skywarth/darkest-PR/tree/c2d6eedc35af9b2eb5c70299ecb80a812d660f74) | 0 / 2 | 0 / 2 | 0.0% | 1 | 14 |

## Where the 96 misses occurred

- **37 in custom HTTP clients.** [Codehawk](https://github.com/bts-io/codehawk/blob/9f67bff5aba2dac09d4b7472802927261a475244/packages/action/src/github.ts#L66-L88) supplies the transport and base URL through destructured defaults and returns its own response object. [Diffinery](https://github.com/codician-team/diffinery/blob/bbfcbd52a52ee2bee36e0afb24e2c0f9d41dc7e4/apps/cli/src/github.ts#L103-L125) uses a client with retries and pagination. Its [star counter](https://github.com/codician-team/diffinery/blob/bbfcbd52a52ee2bee36e0afb24e2c0f9d41dc7e4/apps/diffinery/src/web/github-stars.ts#L35-L43) receives fetch as a function argument. Together these projects contain 21 missed requests and 16 missed downstream reads.
- **33 in electron/trop.** Its [context types](https://github.com/electron/trop/blob/74e802476ff86332eaa59244bc25ed5cb0b6158f/src/types.ts#L1-L25) use `Pick`, `Omit` and intersections. It also passes [untyped event-handler parameters](https://github.com/electron/trop/blob/74e802476ff86332eaa59244bc25ed5cb0b6158f/src/index.ts#L876-L915) through the Probot framework. The analyzer recognized a simpler typed context in the same repository.
- **12 in wei/pull.** A [class field typed as `ProbotOctokit`](https://github.com/wei/pull/blob/197574c0f0d1f547598f015952c564bd3a331816/src/processor/pull.ts#L20-L38) is a different way of receiving the client from `Context.octokit`.
- **Eight in robin.** Several helpers receive [`octokit: any`](https://github.com/antongulin/robin/blob/7405b1eee45c3f0c94aab5c71a0c82d2405a09c3/src/main.ts#L504-L526). A familiar method name on that parameter does not establish the API's identity.
- **Six in two other Probot clients.** [close-issue-app](https://github.com/offu/close-issue-app/blob/4e44a29391ca3db893697197cc1a0977c44b070e/src/api.ts#L1-L19) uses the older `context.github` member. [darkest-PR](https://github.com/skywarth/darkest-PR/blob/c2d6eedc35af9b2eb5c70299ecb80a812d660f74/src/ActionHandler/ActionHandlerStrategy.ts#L13-L32) accesses its context through a getter backed by a private field.

These are observed patterns at missed sites. They suggest where to add tests. They do not establish that a single change would recover every site in a group.

### Could omitted imports explain the result?

After scoring, a separate diagnostic followed available relative TypeScript imports and re-exports using `pinImports`, keeping the same revisions and registration rules. It added 72 source files to four failing projects. The comparison below is restricted to the original labeled files. The extra files contained five predictions that were outside the labeled sample and were not scored.

| Project | Original files | Expanded files | Matches on original sites before and after |
| --- | ---: | ---: | ---: |
| bts-io/codehawk | 2 | 6 | 0 / 29 |
| antongulin/robin | 2 | 28 | 4 / 12 |
| electron/trop | 3 | 30 | 1 / 34 |
| skywarth/darkest-PR | 2 | 17 | 0 / 2 |

The exact matched sites stayed the same in all four. The other failing projects either had no additional eligible relative imports or, for Diffinery, exceeded the 64-file and 1 MiB limits. This diagnostic did not install external packages or expand the analyzer's budgets.

## How the sample was built

The analyzer stayed frozen throughout this test. The project search used GitHub's descending star order, with the following two queries.

- `topic:github-actions pull request language:TypeScript stars:>10 fork:false`
- `topic:probot language:TypeScript stars:>10 fork:false`

The selection excluded archived projects, repositories without an identified license, projects above 12,000 KB by GitHub's size field, and all owners from the previous benchmark. The first ten qualifying pull-request clients and first six qualifying Probot projects came from distinct owners. Each needed a production TypeScript call to a covered operation. The sample covers selected GitHub REST clients and cannot establish performance on arbitrary languages, APIs or entire repositories.

One or two application files per project were selected by inspecting the source for covered calls, with two additional helper files across the sample. [The manifest](../tests/impact/oss/independent-pins.json) fixes the 27 files by commit and SHA-256. The [labels](../tests/impact/oss/independent.json) contain 139 positive sites and 71 controls across 25 files. Source and labels were fixed before either analyzer ran. Tests check their digests and reject overlap with prior owners or source hashes. The labels were manually reviewed in this evaluation and have not received a second independent review.

The harness uses the same 58 GitHub operations and 92 simulated changes as the earlier validation. There are no repository-specific SDK overrides. A hit requires the matching file, line, column, operation and field where applicable. Unmatched predictions, including those in helper files, count as extras. Negative controls include webhook fields, unrelated response fields and calls to other services. The scoring input checks also recognize the new receiver spellings.

Calls are labeled at the SDK operation or concrete verb-and-route boundary. A higher-level call that forwards to an already labeled request is not counted twice. The [explicit `method: 'HEAD'` argument](https://github.com/ohmyzsh/ohmyzsh-bot/blob/138d794d184c5fcd6967cb22bdf171cbc8a3a1d5/src/actions/triage.ts#L167-L172) is counted as a source reference to `repos.getContent`. Excluding that one site yields 42/138 (30.4%) for Phase 7.4. No downloaded application was executed and no runtime failures were inferred.

## Reproduce the paired test

Run from the project root with dependencies installed. The first command fetches missing pinned inputs. Subsequent runs can use the cache offline.

```sh
node tests/impact/oss/run.ts --independent --fetch --check
node tests/impact/oss/run.ts --independent-73 --check
```

The second command requires Git and local commit `da15480fb92d06afe7b1b67ebe22f3e1d0ef6d1c`. The [baseline loader](../tests/impact/oss/previous.ts) reads only the old ContractGuard worker modules from that commit into a temporary directory. Both versions use the same TypeScript installation. No checkout or branch switch is needed.

`--check` verifies the [recorded results](../tests/impact/oss/independent-results.json), including exact site digests and per-project counts. Add `--json` to inspect individual matches, misses and diagnostics. Adding `--target` exits with status 1 for both analyzers because neither achieved 90% recall. The other requirements are at least 95% precision and zero flagged controls. Both complete JSON outputs reproduced byte for byte on offline reruns.

## Next evaluation

Treat these 16 repositories as regression cases once development resumes. Prioritize framework-provided clients and custom transport wrappers, with negative tests for lookalike methods, overwritten clients and other origins. Measure operation calls and field reads separately on the next unseen sample.
