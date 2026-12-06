# Phase 4 evaluation and support matrix

Report `P4-20261205-01` · December 5, 2026 · engine `0.2.0` · ruleset `2`

ContractGuard found 66 of 67 labeled breaking changes across nine held-out API designs, with zero false alarms. It detected only 11 of 38 method deletions on public OpenAPI documents. In the other 27, an unsupported feature blocked the parser before the engine could compare operations. The difference matters when deciding whether to use ContractGuard to gate a pull request.

## Reproduce the measurements

From the repository root, use the Node version in `.node-version` (24.22.1). Install once with `npm ci`. The comparisons then run offline. PowerShell users can substitute `npm.cmd`.

```sh
npm test
npm run test:corpus
npm run evaluate -- --output my-results.json
```

- `npm test` runs the sample API, parser, engine, CLI and Vitest evaluation tests.
- `npm run test:corpus` replays all 211 labeled comparisons. A previously correct case must still match its label. A known miss may be fixed. A new miss, a changed unresolved verdict, or a missing case fails the command. Each benchmark trial must return its expected finding, and the 20 measured reports on each input pair must agree.
- `npm run evaluate` measures the current engine. With `--output` it writes case-level expected and actual findings, diagnostic codes, source hashes and individual timings to JSON. Its exit status indicates whether the measurement ran. Use `test:corpus` to enforce the published regression baseline. [Published results](../tests/evaluation/results.json)

## Inputs and ground truth

| Panel | API designs or documents | Comparisons | How labels were assigned |
| --- | ---: | ---: | --- |
| Calibration | 2 authored designs | 27 | Parcel tracking and leases. Includes four root-server cases. |
| Held out by API family | 9 authored designs | 108 | Reservations, telemetry, audio, locales, outlines, receipts, ledger, map tiles and exports. Includes recursive objects, arrays, typed dictionaries, multiple media types, read/write visibility and status ranges. |
| Public controls | 38 upstream documents | 38 | Compare each unmodified document with itself. Expect a complete pass with zero findings. |
| Public deletions | Same 38 documents | 38 | Remove one method selected before comparison, retaining its path and sibling methods. Expect exactly one `CG002` at that operation's `/method` location. |

The authored cases have explicit edits and labels fixed before the accuracy run. Their 11 different API designs meet the diversity count. Of the 135 scenarios, 48 are expected-complete controls with no breaking finding and 12 exercise incomplete or invalid analysis. The remaining 75 are expected-complete breaking scenarios. A case can have several findings. The nine held-out families were reserved before measuring and their labels were retained after observing the miss. This is a project-authored evaluation, with no independent human adjudication. [Catalog](../tests/evaluation/corpus.json) · [Edits and labels](../tests/evaluation/cases.jsonl)

The public panel includes **every top-level JSON file** in the installed `@readme/oas-examples@6.0.0/3.0/json` directory. It contains real API examples, narrow feature fixtures and multiple Petstore variants. Related files are available to the resolver. The cookie-parameter example informed the literal-server fix, leaving **10 of 37** previously unexamined public documents fully analyzed. The lock records the upstream commit, raw SHA-256 hashes, and method chosen in each document. The dependency carries its upstream license files. [Corpus lock](../tests/evaluation/lock.json) · [Upstream package at the pinned commit](https://github.com/readmeio/oas/tree/66bf1098b0cbbbba767b7e88ca2fd5e960d684a1/packages/oas-examples)

## Finding accuracy and coverage

A finding must match the rule ID, operation and exact location **within the same case**. Duplicate predictions receive no extra credit and fail the exact-case check. Precision is TP / (TP + FP). Recall is TP / (TP + FN). A zero denominator is undefined. Only cases labeled complete enter the authored breaking-finding totals. An unexpected incomplete result on one of these cases still counts as a missed finding. Exact-case agreement also checks warnings, diagnostic codes, analysis state, compatibility, policy decision and exit code on every case.

| Panel | Exact cases | Incomplete results¹ | True positives | False positives | Missed | Precision | Recall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Authored calibration | 27/27 | 4/27 | 12 | 0 | 0 | 100% | 100% |
| Authored held-out | 107/108 | 9/108 | 66 | 0 | 1 | 100% | 98.5% |
| Authored total | 134/135 | 13/135 | 78 | 0 | 1 | 100% | 98.7% |
| Public unchanged | 11/38 | 27/38 | 0 | 0 | 0 | Undefined | Undefined |
| Public method deletion | 11/38 | 27/38 | 11 | 0 | 27 | 100% | 28.9% |

¹ Includes invalid inputs. The held-out panel had 100 cases labeled complete and eight deliberate challenges. All eight challenges received their expected verdict. The ninth incomplete result was the missed break. Review findings were scored separately. All three expected authored review findings matched, including two on the held-out panel. No duplicate finding was emitted.

**The missed break.** In `telemetry/fractional-offset-above-bound`, both versions require `offset >= 2`, but the new contract changes its type from `number` to `integer`. An old client can send `2.5`. The engine could not establish a reachable fractional value and returned `schema-proof`, exit 2. That blocks a pass but misses the specific `CG008` finding. The miss remains in the published recall denominator.

**Public coverage.** The 11 public documents that completed analysis all passed unchanged and all produced the correct finding on deletion. The other 27 returned partial analysis with an `unsupported` diagnostic in both tests. The first blocker on the unchanged controls was root tags (9), security schemes (3), contact or license metadata (3), composition (3), reference siblings (2), named examples (2), and one each for callbacks, links, external documentation, a reserved header and server variables. Each document may contain further blockers. The 95% precision and recall targets were met on labeled supported held-out changes. End-to-end public deletion recall fell well short.

## Rule support matrix

Counts below are held-out **breaking findings** on cases labeled complete. Every rule in the table has at least one independently labeled positive example. Some rules have few examples, especially `CG005`, so a perfect sample score offers limited evidence for that individual rule.

| Rule | Change checked | Found / expected | False positives |
| --- | --- | ---: | ---: |
| CG001 | Remove a path and its operations | 4/4 | 0 |
| CG002 | Remove a method on a retained path | 3/3 | 0 |
| CG003 | Add a required parameter | 4/4 | 0 |
| CG004 | Make a request parameter required | 3/3 | 0 |
| CG005 | Make a request body required | 1/1 | 0 |
| CG006 | Add a required request property | 3/3 | 0 |
| CG007 | Make an existing request property required | 3/3 | 0 |
| CG008 | Narrow the allowed request types | 6/7 | 0 |
| CG009 | Remove an allowed request enum value | 4/4 | 0 |
| CG011 | Disallow null in a request | 2/2 | 0 |
| CG012 | Remove a required response property | 3/3 | 0 |
| CG013 | Make a required response property optional | 3/3 | 0 |
| CG014 | Permit a response value outside the old type | 7/7 | 0 |
| CG015 | Add a possible response enum value | 4/4 | 0 |
| CG016 | Permit null in a response | 3/3 | 0 |
| CG019 | Remove a supported request media type | 2/2 | 0 |
| CG020 | Add a response media type outside previous coverage | 4/4 | 0 |
| CG021 | Add a possible response status outside previous coverage | 3/3 | 0 |
| CG023 | Change allowed additional properties incompatibly | 4/4 | 0 |

| Other feature or rule | Current behavior |
| --- | --- |
| Removed request parameter or optional response property (CG025), renamed path parameter (SDK001), changed operation ID (SDK002), removed documented success status (CG021) | Emit review findings when applicable. Warnings have a separate score. |
| Bounds (CG010, CG017), patterns, formats, uniqueness, multiples | Parser models supported constraints. A changed constraint can produce partial analysis. Even an unchanged constraint can limit the proof of a type change, as the telemetry miss demonstrates. |
| Response headers (CG018), security (CG022), parameter encoding or serialization (CG024) | Unsupported declarations produce incomplete analysis. |
| Servers | Accept literal root server URLs and their descriptions. An omitted or empty root server list defaults to `/`. A changed URL list returns incomplete. Templates, variables and path- or operation-level overrides remain unsupported. |
| Schema references and composition | Traverse supported local and recursive references within the configured root and resource limits. Unsupported composition and reference siblings produce diagnostics. |
| Input scope | Local OpenAPI 3.0.x JSON or single-document YAML. Unsupported dialects, parser features and invalid references block a pass. The public measurements here use JSON. |

## Performance and reproducibility

The small pair is the original course API. The boundary pair contains 224 operations with 12 reading properties per operation. The old document is 1,048,576 bytes and the new document is 1,048,575 bytes. A single integer property changes to a string in each pair. Long property descriptions contribute to the boundary fixture's size. More densely structured schemas can reach the parser's node or comparison limits sooner.

For each pair the runner measures ten new CLI processes followed by ten comparisons in the same parent process, excluding one warm-up call. Both modes load both contract files on every comparison. CLI timing includes process startup, output and parsing the JSON report. “Fresh CLI” does not imply an empty OS file cache. Trials run sequentially and use nearest-rank percentiles across all ten observations in each group, so p95 is the maximum observed. All raw trials and hashes are in the published results.

| Input pair | Mode | p50 | p95 | Correct findings |
| --- | --- | ---: | ---: | ---: |
| Course (1,694 and 1,695 bytes) | Fresh CLI | 346.6 ms | 368.8 ms | 10/10 |
| Course | Warm parent | 136.2 ms | 144.0 ms | 10/10 |
| Boundary | Fresh CLI | 568.8 ms | 582.0 ms | 10/10 |
| Boundary | Warm parent | 323.0 ms | 335.1 ms | 10/10 |

Both pairs produced an identical full JSON report, including finding fingerprints, across all 20 measured runs of each pair. The raw report hashes and input hashes appear under `bench` in the results.

The run used Node 24.22.1 bundled with VS Code on Windows x64, OS build 10.0.26300, Intel Core Ultra 7 258V, eight visible logical CPUs and 31.48 GiB visible memory. The proposed p95 target is two seconds on a 2-vCPU, 4-GiB runner. The reference-machine result remains open.

The implementation starts from Git revision `37b161ee96798fb014853afbf2601ce73226936f` plus the Phase 4 changes. The results record SHA-256 for each production and evaluator source file and the npm lockfile. The corpus manifest digest is `ca37b7c553cd9737db1fd23645dacb7db4ea386247a75ca558ee2a6a4da85cd4`. Project text hashes normalize CRLF to LF. Upstream file hashes use original bytes. [Evaluator](../tests/evaluation/run.ts) · [Performance fixtures](../tests/evaluation/benchmark.ts) · [Machine-readable report](../tests/evaluation/results.json)
