# Explaining a finding

ContractGuard computes a verdict before requesting advice. The CLI and GitHub both use the same [explanation code](../packages/explanations/index.ts). Only the comparison engine sets findings, fingerprints, diagnostics, policy decisions and exit codes.

## Try the course example

Run this from the project root. In PowerShell, use `npm.cmd` in place of `npm`.

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --explain
```

With no `GEMINI_API_KEY`, the command stays offline. It reports `CG014`, the integer-to-string change, `AI explanation unavailable (missing-key)` and a suggestion to preserve the integer representation or version the endpoint. Exit 1 is expected.

To request advice from Gemini, get a key from [Google AI Studio](https://aistudio.google.com/apikey). Save `GEMINI_API_KEY=your_key_here` with your own value in the Git-ignored `.env` beside ContractGuard's `package.json`. Rerun the command above. The local CLI reads only that setting, only for `--explain` scans with findings. It never searches the input contracts' directories for credentials.

A shell variable takes precedence over the file. Setting it to an empty value disables the file fallback when the shell preserves empty variables. In PowerShell 7.1 or newer, this example masks the key as you type and sets it for the current session.

```powershell
$env:GEMINI_API_KEY = Read-Host -MaskInput "Gemini API key"
npm.cmd run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --explain
```

Keep the key out of command arguments, tracked files and logs. Use `Remove-Item Env:GEMINI_API_KEY` to clear the session override and use the local file again. The flag authorizes external processing and may incur charges. Omitting `--explain` leaves the report unchanged and makes zero model requests. GitHub uses a [separate repository opt-in](github.md#optional-explanations-for-same-repository-pull-requests) and never reads the local file.

## What leaves the machine

The [evidence builder](../packages/explanations/evidence.ts) prepares one anonymized change at a time. The [Gemini adapter](../packages/explanations/provider.ts) calls Google's [Interactions API](https://ai.google.dev/gemini-api/docs/interactions) with `gemini-3.5-flash-lite`, revision `2026-05-20` and [structured JSON output](https://ai.google.dev/gemini-api/docs/structured-output). Each request sets `store: false` to disable stored conversation state. Review your Google project's data handling, retention and spending settings before enabling external processing.

| Sent as evidence | Kept out of the prompt |
| --- | --- |
| Rule, classification, built-in rationale, HTTP method and affected part of the operation | Repository and file names, path strings, property and parameter names, operation identifiers and raw JSON pointers |
| Response status or parameter location when available | Headers, server URLs, descriptions, comments, literal examples and source code |
| Type, nullability, presence, required or allowed flags, enum counts | Enum values, arbitrary strings, diagnostics, full document contents and input hashes |
| A short ID derived from the anonymized evidence and adapter versions | Original finding fingerprint, credentials and consumer identities |

The API key is used only for authentication. The provider receives a delimited JSON object and fixed instructions. No tools are enabled. Unknown rules fall back locally. The underlying comparison report still contains original evidence, so handle that file as you would the input contracts.

## Read the output

Use `--format markdown --output review.md` for the [offline course report](course-change.md). It uses the same finding layout as the GitHub Actions summary. Add `--explain` to request model advice. The default compact text output remains available without either flag.

The report gives the provider's recommended fix first. For a breaking change, the alternative preserves the old contract during migration. A consumer action helps only callers that adopt it. Review findings get a review step and stay separate from proven breaks.

The local renderer decodes JSON Pointer escapes and displays nested fields such as `lines[].amount`. It inserts the endpoint, field, previous and new values, explanation, ordered provider suggestions and limitations **after** the anonymous lookup. Illustrations cover numeric responses changing to strings, the reverse, fractional numbers crossing an integer boundary and numeric request validation. These are hypothetical examples of value semantics. They do not establish that a specific sample passes all schema constraints or was sent over the network.

Use `--format json --explain --output report.json` for a machine-readable result. The comparison report remains version 1. The optional `explanations` object now uses version 2 with `provider`, `model`, `promptVersion`, `requests` and `records`. Match records to findings by `fingerprint`. In the separate GitHub guidance artifact, also match `path`.

Each record includes `operation`, `area`, optional `field`, `previous`, `current`, `explanation`, `possibleImpact`, optional `example`, `remediations`, optional `consumerAction` and `limitations`. Display values are bounded. Use the original finding for full input evidence. In version 2, `remediations` contains local provider guidance in priority order. Client-side steps have moved to `consumerAction`.

| Status | Fields and meaning |
| --- | --- |
| `available` | Gemini supplied `possibleImpact` and `consumerAction`. The `cached` flag records reuse of those two fields. |
| `unavailable` | Local advice and a `reason` of `missing-key`, `invalid-response`, `timeout`, `provider`, `budget` or `unsupported`. |

Prompt 2 asks Gemini for a concrete consequence and a client action. The adapter checks message completion, model identity, a single text block, exact fields, the supplied ID, sentence lengths and plain-text formatting. It rejects leaked internal labels, tool calls, extra fields, common command patterns and unqualified impact claims. The binding ID is never rendered. Strict formatting can reject an otherwise useful answer. Text filters cannot establish factual accuracy. No recommendation is automatically applied.

## Cost, latency and failure behavior

- Each CLI invocation or single PR scan shares one budget across all findings and entries. There are at most four serial requests including retries. Each request allows 4 KiB of JSON input, 384 output tokens and 16 KiB of response data. A clean scan with no findings makes zero requests.
- Each request has up to six seconds within a 15-second batch deadline. HTTP 503 without `Retry-After` allows one retry after 500 ms. Other failures, invalid output and timeouts stop new requests for that batch. Remaining findings keep offline advice.
- Validated responses are reused for the same anonymized evidence, prompt version, provider and model inside that scan only. Two different field names with the same change can share advice while keeping distinct original fingerprints. There is no cross-repository or persistent cache.
- A new invocation, another PR or a rerun has a fresh budget. These limits do not cap monthly spending. A push to the base branch can trigger many independent scans. Apply account-level limits where appropriate.

## Review evidence

### Live course example

On December 13, 2026, the user ran the course comparison above with prompt 1. Gemini returned a suggestion in one request. The offline comparison produced the same `CG014` finding and failed compatibility verdict. The label `AI suggestion (unverified)` means a reviewer still needs to assess the recommendation.

Gemini correctly identified the risk to callers expecting integer credits. The generated explanation repeated an internal finding ID and the label `typeChange`. That feedback led to prompt 2 and local rendering of the facts.

#### Prompt 2 review

On December 13, 2026, the user repeated the course comparison with prompt 2. Gemini returned an accepted response in one request. The explanation omitted internal labels and separated the provider fix from client migration. The verdict stayed `breaking (complete, fail)`.

Gemini warned about parsing errors. A separate local check of the [sample consumer](../apps/sample-api/consumer.ts) pinpoints the failure more precisely. Both versions returned HTTP 200, and both responses parsed as valid JSON.

| Sample server | Parsed `credits` | Original client | Addition without validation |
| --- | --- | --- | --- |
| v1 | `3` | Returns `6` | `6` |
| v2 | `"3"` | Throws `Expected integer credits, received "3"` | `"33"` |

The client checks for an integer before adding three credits. Keeping the field numeric and integer-valued in the existing contract and implementation protects that client. If a new version uses text, document which strings are valid and have migrating clients validate and convert them before arithmetic. Accepting arbitrary strings in a data model leaves that calculation unsafe.

### Offline examples

Run `npm run test:explanations` and `npm run test:github` offline. The [test examples](../packages/explanations/explanations.test.ts) use authored responses to check evidence association and rendering. The following review covers those examples only.

| Example | Evidence and review |
| --- | --- |
| Course `CG014` | Integer to string permits a decoding failure. The suggestion preserves integer output or versions the change. No deployed caller is identified. |
| Reversed readings `CG001` | The old health route is absent. Keeping it temporarily is actionable without assuming current traffic. |
| Reversed readings `CG008` | A numeric query parameter narrows to integer. A fraction was valid before and may now be rejected. |
| Reversed readings `CG025` | The removed parameter may still be sent. The example leaves server handling unknown, consistent with the incomplete result. |
| Reversed readings `CG014` | An integer response widens to number. A fraction may no longer decode as an integer. No actual response is claimed. |

The reversed readings example uses `fixtures/comparison/readings-compatible.yaml` as the old file and `fixtures/comparison/readings-v1.yaml` as the new file. It exits 2 because a known break coexists with incomplete analysis.
