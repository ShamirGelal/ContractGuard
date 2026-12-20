# Phase 7.5 consumer data flow

**December 20, 2026 · P7.5-20261220-01 · Windows · Node 24.24.0**

The analyzer found **127 of 139 labeled uses** in the [16 projects first evaluated in Phase 7.4](phase-7-4-independent.md). The original 43 hits rose to 127 with the same source pins, operation bindings, synthetic changes, positive sites and controls. No extra predictions were scored. The projects informed development, so this is a regression measurement. The next estimate of generalization needs independently selected, unseen projects.

## What the numbers mean

| Measure | Phase 7.4 | Phase 7.5 |
| --- | ---: | ---: |
| Exact matches | 43 / 139 | 127 / 139 |
| Recall across sites | 30.9% | 91.4% |
| Mean recall across projects | 58.5% | 93.2% |
| Projects reaching 90% | 9 / 16 | 14 / 16 |
| Measured precision | 43 / 43 | 127 / 127 |
| Negative controls flagged | 0 / 71 | 0 / 71 |
| Conditional matches | 0 | 34 |
| Scans with partial coverage | 16 / 16 | 16 / 16 |

A match requires the labeled location, operation and property for the simulated change. A compatible call site or field read can still match. The score measures how well ContractGuard locates dependencies. It does not measure how often callers throw, how often APIs change, or the completeness of the OpenAPI rules. Excluding conditional matches leaves 93/139 sites (66.9%). The JSON report labels those possible paths so a reviewer can verify their assumptions.

| Kind of use | Phase 7.4 | Phase 7.5 |
| --- | ---: | ---: |
| Octokit calls | 35 / 86 | 84 / 86 |
| Pagination | 2 / 2 | 2 / 2 |
| Route-string request | 1 / 1 | 1 / 1 |
| HTTP wrappers | 0 / 21 | 16 / 21 |
| Response-field reads | 5 / 29 | 24 / 29 |

Field-read recall is **82.8%**. The overall score includes 110 operation sites. Of the 92 simulated changes to 58 operations, the CG014 type-change findings had 17 of 21 labeled sites located. The suite has no ground truth for runtime failures in these open-source projects.

## Evidence in a small application

The [catalog client](../fixtures/impact/flow/catalog.ts) uses a promise callback to decode a fetch response. In [the view](../fixtures/impact/flow/view.ts), `renderCourse()` reads `course.credits` on line 10 and passes it to `projectedCredits()`. The analyzer links that read to a throwing type check on line 4 and the arithmetic on line 5. One dependency is counted. The offline test feeds both OpenAPI examples to this client with a mocked transport. The v1 numeric value produces 6. The v2 string throws before arithmetic.

The guard classification requires a trace to the same read and source, an immediate rejecting check, and an unconditional path in the supported analysis. Matching a field name alone is insufficient. Runtime traffic remains unknown. The deterministic comparison and exit status are independent of the optional consumer analysis.

## Remaining misses

| Repository | Found | What stopped the trace |
| --- | ---: | --- |
| codician-team/diffinery | 1 / 8 | The client splits URL building, retry logic, response validation and pagination across methods. |
| bts-io/codehawk | 26 / 29 | A PATCH request has two possible route templates without a proven segment count. The request and two reads stay unresolved. |
| antongulin/robin | 11 / 12 | A client initialized inside a try block reaches a helper outside that block. The assignment proof does not cover that path. |
| electron/trop | 33 / 34 | The type of a destructured context comes from a dependency absent from the pinned snapshot. |

The other twelve projects matched every labeled site. All 16 still have unresolved areas, including imports and flows outside the selected examples.

## Reproduction

Run these commands from the repository root with Node 24. Add `--fetch` on the first benchmark run to populate the verified cache. Downloaded client code is parsed as data. The only executable consumer test here uses the local course fixture.

```sh
npm run test:impact
node tests/impact/oss/run.ts --independent --check --target
node tests/impact/oss/run.ts --independent --json
node tests/impact/oss/run.ts --replication --check --target
```

The original cohort name `--independent` is retained. [Current results](../tests/impact/oss/phase75.json) record project counts, diagnostics and a digest of the exact hit, miss and extra locations. [Historical results](../tests/impact/oss/independent-results.json) preserve the Phase 7.3 and 7.4 measurements. The previous 45 distinct clients stayed at 350/357 sites with no extra predictions. Repeated configurations of the same projects are excluded from that total.

All nine current configurations reproduced their recorded counts and site digests. Seven passed the quality target. The sparse configuration still found only 147/205. The initial label set still counts two subsequently reviewed model reads as extras. Strict TypeScript checking passed. The test suite passed 122 Node tests and 9 Vitest tests. Windows permissions prevented one directory-link test. Concurrent evaluation and testing ran into contract-loading time limits, so the final checks ran separately without changing the limits.
