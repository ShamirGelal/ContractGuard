# ContractGuard

## Automatic pull request history

The [Phase 9 setup guide](docs/history.md) connects GitHub Actions to a private AWS history store and an authenticated React dashboard. Once enabled, scans for PRs targeting `main` appear automatically with their scan time, revision, Actions attempt and findings. A history upload failure leaves the compatibility decision intact.

Run `npm run test:history` and `npm run build:history` locally. Deploy the Terraform stack, invite a viewer and verify it with `npm run activate:history` before enabling delivery. The hosted dashboard starts empty and never seeds demo history.

## Explore findings and scan history

Use Node.js 24.12 or newer in the 24.x series. From the project root, run `npm ci` and then `npm run dashboard`. In PowerShell, use `npm.cmd`. Open the private loopback link printed by the server.

The dashboard starts with labeled demo history. Open the newest course scan to follow the changed response type into a TypeScript guard. **Open reports** replaces the demo with your selected CLI JSON reports or extracted GitHub Actions artifacts. For a local history folder, start with `npm run dashboard -- --reports .contractguard/scans` after saving reports there.

[Dashboard walkthrough, API and limitations](docs/dashboard.md)

## Compare two API contracts

ContractGuard checks whether clients written for the old contract can still call the new API and consume its responses. It compares two local OpenAPI 3.0.x files offline by default. From the project root, install dependencies with `npm ci` using Node.js 24.12+ in the 24.x series. On Windows PowerShell you can use `npm.cmd`.

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json
```

The course comparison exits with code 1 and reports `CG014` on `GET /courses/{courseId}`. The old response promised integer credits. The new response permits a string. The finding includes the property location and both types.

| Try a different pair | Old file under `fixtures/comparison/` | New file | Expected result |
| --- | --- | --- | --- |
| Compatible change | `readings-v1.yaml` | `readings-compatible.yaml` | Exit 0. The server accepts a wider range of numbers and returns a narrower range. |
| Removed endpoint | `readings-v1.yaml` | `readings-removed.yaml` | Exit 1. `CG001` identifies `GET /readings`. |
| Invalid input | `readings-v1.yaml` | `invalid.yaml` | Exit 2. The new operation is missing its responses. |

For machine-readable output, add `--format json`. To save the report, add `--output report.json`. Each contract defaults to its own directory for references. Use `--old-root <dir>` and `--new-root <dir>` to allow shared files within each snapshot. The direct entry point is `node apps/cli/contractguard.ts`.

```sh
npm run --silent compare -- fixtures/comparison/readings-v1.yaml fixtures/comparison/readings-compatible.yaml --format json
```

| Exit | Meaning under the built-in policy |
| --- | --- |
| 0 | Comparison completed. Review warnings, such as a generated client method changing name, can accompany a pass. |
| 1 | Comparison completed and found a breaking change. |
| 2 | Analysis was incomplete, an input was invalid, or the command failed. Any established findings are retained when comparison stops partway. |

### What the checker compares

| Area | Behavior |
| --- | --- |
| Operations and parameters | Detects removed paths and methods, new required parameters, newly required parameters and request bodies. Matches header names case-insensitively and path placeholders by position. A removed request parameter needs review because handling of clients that still send it is unspecified. |
| Payload schemas | Traverses referenced schemas, nested objects and arrays. Checks types, primitive enums, nullability, required keys and additional properties in the request or response direction. An integer response satisfies a number contract. A number response can contain a fraction that an integer contract rejects. |
| Property visibility | Projects read-only properties out of the request's declared properties and write-only properties out of the response's. Additional-property rules govern undeclared keys in that view. Optional response property removals also surface as review warnings. |
| Status and media coverage | Matches exact status, then status range, then `default`. Matches concrete media types and type/subtype wildcards by specificity. The policy flags newly uncovered response statuses and media types and removed request media types. |
| Limits | Changes to bounds, patterns, formats, uniqueness or multiples produce an incomplete result. Unsupported parser features, ambiguous media types and comparison limits also block a pass. A newly added operation and unused components do not introduce obligations for old callers. |

For a schema break, the engine checks that an example value could reach the changed location under the sending contract. If it cannot establish that, it reports uncertainty. The tool analyzes documented wire behavior. Runtime behavior and generated SDK source compatibility have separate requirements.

JSON reports include analysis state, policy decision, coverage, diagnostics, rule IDs, schema locations, before/after evidence and stable finding fingerprints. Input manifests include the SHA-256 of every loaded contract file. A formatting edit can change an input hash while leaving a finding's fingerprint intact.

## Explain findings and suggest fixes

Add `--explain` to see why a change matters and how to fix it. Without an API key, ContractGuard provides offline advice. Gemini can add an assessment of consumer impact and a suggested migration step. The compatibility verdict stays the same either way.

### Optional Gemini AI setup

With a key, `--explain` allows up to four requests to Gemini per comparison using [anonymized evidence](docs/explanations.md#what-leaves-the-machine). Requests may incur charges. Without `--explain`, the CLI skips `.env` and makes no model requests.

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Create a file named `.env` in the ContractGuard project root, beside `package.json`. If the file already exists, open it.
3. Add this line, replacing `your_api_key_here` with your key, then save the file.

   ```dotenv
   GEMINI_API_KEY=your_api_key_here
   ```

   **Never commit your API key.** Git ignores the project's `.env` file. If your shell already defines `GEMINI_API_KEY`, that value takes precedence.

4. Run the sample comparison from the project root. In Windows PowerShell, use `npm.cmd` in place of `npm`.

   ```sh
   npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --explain
   ```

Look for **Why it matters (AI suggestion, unverified)** to confirm Gemini supplied advice. Exit code `1` is expected because the sample contains a breaking change.

### Read and export the report

For the course example, a caller expecting an integer can reject the new string value. In JavaScript, adding 3 to `"3"` produces `"33"`. The report puts the provider fix first, then separates the versioning alternative from changes an individual caller could make.

Preview the [Markdown report](docs/course-change.md) locally without a model request. Add `--explain` to include Gemini's assessment of consumer impact and migration advice.

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --format markdown --output review.md
```

Use `--format json --explain` for `explanations.records` linked to findings by fingerprint. [Setup, output fields and privacy](docs/explanations.md)

## Trace a breaking change to TypeScript code

Use `--consumers` with a [consumer registration](apps/sample-api/consumers.json) to trace findings to specific functions in a local TypeScript or TSX snapshot. This step runs offline and needs no Gemini key.

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --consumers apps/sample-api/consumers.json
```

In the [sample client](apps/sample-api/consumer.ts), `projectedCredits()` reads `credits` on line 11. Its check on line 12 rejects a string before the addition on line 15. Both API versions return valid JSON. The type check explains why the client fails with v2. The comparison still exits with code 1.

To follow the same change across files, run the [two-file example](fixtures/impact/flow/consumers.json).

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --consumers fixtures/impact/flow/consumers.json
```

[catalog.ts](fixtures/impact/flow/catalog.ts) decodes the response. In [view.ts](fixtures/impact/flow/view.ts), `renderCourse()` passes `course.credits` to `projectedCredits()`. The report links the read on line 10 to the throwing check on line 4. The offline test uses both contracts' JSON examples. The old value `3` produces `6` and the new value `"3"` throws.

The [sample report](docs/course-impact.md) distinguishes a conflicting check from a field read or call site that needs review. Add `--format json` for the versioned `impact` object or `--format markdown --output review.md` to save a report. Add `--explain` separately for optional Gemini advice. Consumer source stays local.

See [registering a consumer](docs/consumer-impact.md) for file hashes, generated clients, supported patterns and unresolved coverage. A scan with no matches cannot establish that a change is safe for every caller.

### Test against open-source clients

[Phase 7.5](docs/phase-7-5-evaluation.md) found **127 of 139 labeled uses (91.4% recall)** on the 16 repositories where [Phase 7.4 found 43](docs/phase-7-4-independent.md). This includes 24 of 29 response-field reads. Of the 127 matches, 34 are conditional. All 16 scans reported partial coverage. These projects informed the changes, so the score now measures regression performance. A fresh sample is needed to measure generalization.

The [Phase 7.4 evaluation](docs/phase-7-4-evaluation.md) found **72 of 75 uses (96% recall)** on the same 12 repositories that [previously scored 52%](docs/consumer-replication.md). Indirect response-field reads improved from 1/16 to 14/16. No prediction hit the 54 negative controls. These repositories informed the implementation, so this measures regression performance.

When a registration declares the Octokit protocol, ContractGuard recognizes common GitHub SDK imports automatically. It can also follow destructured parameters, SDK aliases, conditional returns and selected HTTP helpers. Use [`--include-imports`](docs/consumer-impact.md#register-a-consumer) to pin local adapters. Omitting those files and their mappings still lowers recall to 147/205 on the original sample.

```sh
node tests/impact/oss/run.ts --fetch --check --target
node tests/impact/oss/run.ts --linked --fetch --check --target
node tests/impact/oss/run.ts --holdout --fetch --check --target
node tests/impact/oss/run.ts --validation --fetch --check --target
node tests/impact/oss/run.ts --replication --fetch --check --target
node tests/impact/oss/run.ts --replication-sdk --fetch --check --target
node tests/impact/oss/run.ts --independent --fetch --check --target
```

The first run fetches pinned public files from GitHub and verifies their hashes. Later runs can omit `--fetch` for offline use. Add `--json` for individual matches and misses. `--check` verifies the published counts. `--target` requires at least 90% recall, at least 95% precision and zero flagged controls. The evaluation never executes downloaded code or contacts Gemini.

The `--independent` flag retains the original cohort name. To compare it with Phase 7.3 using the same cached files, run `node tests/impact/oss/run.ts --independent-73 --check` with Git and commit `da15480` available locally.

## Check pull requests on GitHub

The Phase 5 workflow targets pull requests into `main`. It compares the current base commit with the PR head, including referenced files, using the same engine as the CLI. It also rescans open PRs after a push to `main`. Run `npm run test:github` to exercise the integration locally with simulated GitHub responses.

The default configuration monitors `fixtures/sample/course-v1.openapi.json`. To exercise the breaking case on a test branch, change the response type of `credits` in that file from `integer` to `string`. The expected check is **ContractGuard / compatibility** with one `CG014` finding.

The workflow takes effect once the implementation and workflow files are on the repository's default branch, `main`, with Actions enabled. To enforce the verdict at merge time, require the named check in the branch rules. [Workflow setup and verification](docs/github.md) · [Monitored contracts](.github/contractguard.json)

## Evaluate compatibility coverage

The Phase 4 held-out evaluation found 66 of 67 expected breaks with zero false alarms. On 38 public OpenAPI documents, 11 completed analysis and all 11 flagged a removed method. The other 27 returned incomplete. The report lists the specific rule miss, parser blockers, per-rule scores, and benchmark timings. [Evaluation and support matrix](docs/evaluation.md)

```sh
npm test
npm run test:corpus
npm run evaluate -- --output my-results.json
```

`test:corpus` checks 211 labeled comparisons against the published baseline. `evaluate` writes a fresh measurement with expected and observed findings for each case.

## Inspect an OpenAPI contract

Phase 2 reads one OpenAPI 3.0.x file and prints the operations it describes. Run these commands from the project root with Node.js 24.12+ in the 24.x series. On Windows PowerShell, `npm.cmd` also works.

```sh
npm ci
npm run --silent inspect -- fixtures/sample/course-v1.openapi.json
```

Look for `GET /courses/{courseId}` in `operations`. Follow the schema ID on its `200` JSON response into `schemas`, then follow `properties.credits`. The entry contains `"type": "integer"`. Run the same command with `course-v2.openapi.json` to see `"type": "string"`.

The YAML example reads a book schema from a second file. Its optional `sequel` property points back to the same book schema. Each schema appears once, even when several properties or operations refer to it.

```sh
npm run --silent inspect -- fixtures/parser/library.yaml
```

| Output | What it contains |
| --- | --- |
| `operations` | Operations sorted by path and method, with effective parameters, request bodies and responses. Operation parameters override matching path parameters. |
| `schemas` | Schemas keyed by root-relative file and JSON Pointer. Entries preserve types, constraints, and links to nested schemas. |
| `components` | Reusable schemas, parameters, request bodies and responses declared in the entry file. |
| `references` | The source and target of each resolved `$ref`. Relative references start at the referring file. |

The contract root defaults to the entry file's directory. Pass `--root <directory>` after the filename to allow shared files elsewhere in a project. Failures print a diagnostic on stderr and exit with code 2. Successful inspection exits with code 0. Use `--silent` with npm when piping the JSON into another program.

### Supported inputs and limits

- The parser accepts strict JSON and single-document YAML 1.2 in UTF-8. Duplicate keys fail. YAML aliases, anchors, explicit tags, remote references and references outside the selected root fail.
- The supported subset includes path, query, header and cookie parameters with schemas, media-type schemas and literal examples, request bodies, status-specific and default responses, primitive types, objects, arrays, required names, primitive enums, bounds and nullability. Schema references may be recursive. A chain made entirely of references must reach a concrete object.
- The parser accepts literal root server URLs and optional descriptions. A changed server URL list requires deployment context and returns incomplete. Server variables and path- or operation-level servers remain unsupported.
- Unknown standard fields produce an explicit error. Examples of unsupported features include OpenAPI 3.1, schema composition, authentication declarations, callbacks, response headers and parameter serialization options. The parser treats `x-` extensions as opaque metadata. Inspection establishes support for the modeled structure only.
- Each load has a five-second deadline, accepts up to 32 documents, 1 MiB per file and 4 MiB in total, and caps document nesting and reference chains at 64. Parsing and normalization each have a 50,000-node work budget. The loader expects an unchanged local snapshot during a run.

Run the parser tests offline after dependency installation, or use `npm test` for the full unit and integration suite.

```sh
node --test packages/contracts/parser.test.ts
```

## Run the course API demonstration

Phase 1 demonstrates a breaking API change. A course planner fetches course 101 and adds three credits to its total. Both versions of the API return HTTP 200, but v2 sends the course credits as text. The planner checks the type before adding because JavaScript would evaluate `"3" + 3` as `"33"`.

| Server | Response to `GET /courses/101` | Result from the same planner |
| --- | --- | --- |
| v1 | `{"id":101,"name":"Introduction to Engineering","credits":3}` | `Projected credits: 6` (exit 0) |
| v2 | `{"id":101,"name":"Introduction to Engineering","credits":"3"}` | `Expected integer credits, received "3"` (exit 1) |

The sample server and consumer use only built-in Node modules. The project pins Node 24.22.1 for reproduction.

1. In one terminal, start the original server. Leave it running.

   ```sh
   node apps/sample-api/server.ts v1
   ```

2. Open `http://127.0.0.1:3000/courses/101` in a browser to see the JSON. In a second terminal, run the planner.

   ```sh
   node apps/sample-api/consumer.ts
   ```

3. In the first terminal, press Ctrl+C and start the changed server on the same port.

   ```sh
   node apps/sample-api/server.ts v2
   ```

4. Run the same planner command in the second terminal. The error shown in the table demonstrates how the change affects an existing client. Press Ctrl+C in the server terminal when finished.

The server listens on `127.0.0.1:3000` by default. To use another port, start it with `node apps/sample-api/server.ts v1 3100` and run `node apps/sample-api/consumer.ts http://127.0.0.1:3100`.

## Fixtures and tests

The sample contains one fixed course. A valid but unknown ID returns 404, and a malformed or out-of-range ID returns 400. Each response carries JSON. The two OpenAPI 3.0.3 documents specify the same operation and can serve as inputs to the Phase 2 parser. [Original contract](fixtures/sample/course-v1.openapi.json) · [Changed contract](fixtures/sample/course-v2.openapi.json)

Run the tests with the demo servers stopped or running. Each test server uses its own temporary port.

```sh
node --test apps/sample-api/sample-api.test.ts
```

The tests check the intended difference between fixtures, each server's response against its documented example, both outcomes for the original planner, and error handling for invalid requests.
