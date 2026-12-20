# Downstream consumer impact

Use `--consumers` to answer which parts of a registered application rely on a changed API. The comparison engine decides compatibility first. The analyzer looks for evidence tied to its finding fingerprints. Consumer coverage never changes the verdict, policy decision or exit code.

## See a concrete failure

Run from the project root after `npm ci`. On Windows PowerShell, use `npm.cmd`.

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --consumers apps/sample-api/consumers.json
```

The [course report](course-impact.md) identifies a conflicting check in [projectedCredits](../apps/sample-api/consumer.ts). The function requests `/courses/101` on line 2, parses JSON on line 7 and reads `credits` on line 11. The guard on line 12 throws when `credits` is a string. That prevents the addition on line 15. The separate [HTTP tests](../apps/sample-api/sample-api.test.ts) exercise both versions and confirm this failure for the sample.

A second example covers a generated client, a typed React component, aliases and re-exports. It intentionally includes unresolved code. Both examples exit with code 1 for a known API break.

```sh
npm run --silent compare -- fixtures/impact/invoices-v1.yaml fixtures/impact/invoices-v2.yaml --consumers fixtures/impact/consumers.json --format json --output invoices.json
```

The [course SDK example](../fixtures/impact/sdk/consumer.ts) reads two courses through one wrapper, unwraps `response.data` and destructures `await Promise.all(...)`. The report links both reads to the call on line 6. Only the first read has a throwing guard. This example needs neither an SDK installation nor an API key.

```sh
npm run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --consumers fixtures/impact/sdk/consumers.json
```

## Register a consumer

1. Choose a reviewed local snapshot you have permission to analyze. Place a trusted JSON registration at its root. The registration selects which files to read and which code targets the API being compared. Use a separate registration for each API. ContractGuard does not infer API ownership from similar names.
2. From that directory, compute pins for the files you want analyzed. For another project you can invoke the `hash.ts` script by its absolute path. Use the resulting JSON as the value of `files`. Review source changes before refreshing pins.

   ```sh
   node /path/to/ContractGuard/packages/dependency-analysis/hash.ts src/api.ts src/view.tsx
   ```

   To also pin relative imports and re-exports, run the following from the consumer root.

   ```sh
   node /path/to/ContractGuard/packages/dependency-analysis/hash.ts --include-imports src/view.tsx
   ```

   Review the resulting list before adding it to `files`. This opt-in preparation step reads local TypeScript files under that root, including type imports and index files. It skips missing imports, package imports, dynamic imports and paths outside the root. Links and over-budget inputs fail the command. The comparison worker still reads only the files you pin. Missing imports can leave usage unresolved.

   To reproduce the [sample registration](../apps/sample-api/consumers.json) from the ContractGuard project root, run `npm run --silent consumer:hash -- apps/sample-api/consumer.ts`. The sample manifest sits beside the file, so its relative key is `consumer.ts`.

3. Give each consumer a unique `repository` label. Set `version` to `1` and include at least one binding for each consumer. The [invoice registration](../fixtures/impact/consumers.json) shows a complete multi-file example. This shorter example uses the exact pin for the [course client](../apps/sample-api/consumer.ts).

   ```json
   {
     "version": 1,
     "consumers": [
       {
         "repository": "ContractGuard/sample-api",
         "files": {
           "consumer.ts": "016c7da483de3f0a3a6f2250a78ecb852c79d1259ed953f29d71743908e9a119"
         },
         "bindings": [
           {
             "operation": "GET /courses/{courseId}",
             "baseParameter": {
               "file": "consumer.ts",
               "function": "projectedCredits",
               "parameter": "baseUrl"
             }
           }
         ]
       }
     ]
   }
   ```

4. Pass the registration to `compare` with `--consumers path/to/consumers.json`. Review `impact.status` and each consumer's `unresolved` and `error` fields before drawing conclusions.

### Bindings

Every binding names the exact baseline operation, including the uppercase HTTP method and original placeholder names. Use one or more of the following links. Each generated symbol must have an unambiguous mapping. A binding describes an expected successful JSON response with status `200` by default. Set `status` to another three-digit 2xx string when appropriate.

| Binding | Trusted association | Example |
| --- | --- | --- |
| `origin` | Literal HTTP origin used by a direct fetch. Omit the trailing slash. | `"https://billing.example"` |
| `baseParameter` | Named string parameter of a top-level function used in `new URL('/literal/path', base)`. The registration asserts where that parameter points. | See the course example above. |
| `client` | Named SDK import returning a promise for the decoded JSON body, optionally via a method. | `{"module":"@demo/billing","export":"billing","method":"getInvoice"}` |
| `sdk` | Full method path on an instance of a registered SDK. | `{"name":"github","method":"rest.repos.get"}` |
| `request` | Pinned top-level request function taking a path and optional fetch options, returning a promise for decoded JSON. | `{"file":"api.ts","function":"request"}` |
| `model` | A named import used as a parameter type for the operation's decoded body. | `{"module":"@demo/billing","export":"Invoice"}` |

Direct fetches use the HTTP method and pathname. A path placeholder matches one nonempty segment. Query strings and fragments do not identify operations. Register competing routes explicitly. Ambiguous mappings produce a gap. Runtime origins, router precedence and response status are not independently verified. An incorrect binding can misattribute a usage.

### SDK instances and pagination

Place `sdks` alongside `files` and `bindings` inside a consumer. Declare `protocol` as `octokit` to recognize known GitHub clients without a manual list of imports. You still select the API and its operation bindings. Supply your repository name and file pins as in the [complete example](../fixtures/impact/sdk/consumers.json).

```json
{
  "sdks": {
    "github": { "protocol": "octokit" }
  },
  "bindings": [
    { "operation": "GET /repos/{owner}/{repo}", "sdk": { "name": "github", "method": "rest.repos.get" } },
    { "operation": "GET /repos/{owner}/{repo}/pulls", "sdk": { "name": "github", "method": "rest.pulls.list" } }
  ]
}
```

These mappings cover calls such as the following.

```ts
import * as github from '@actions/github';
const api = github.getOctokit(token);
const response = await api.rest.repos.get({ owner, repo });
const branch = response.data.default_branch;
const pulls = await api.paginate(api.rest.pulls.list, { owner, repo });
```

- Built-in identities include `Octokit` from `octokit`, `@octokit/core`, `@octokit/rest` and `@octokit/action`, `getOctokit` and `GitHub` from `@actions/github`, and `GitHub` from `@actions/github/lib/utils`. The imported types `probot.Context` and `actions-toolkit.Toolkit` expose `octokit` and `github` respectively. A receiver name such as `client` alone provides no evidence.
- Explicit `sources` take priority for a given package and export. Set `"autoDetect": false` alongside a nonempty `sources` list to restrict an Octokit registration to its declared imports. Generic SDKs always require explicit sources. Competing SDK identities are ambiguous.
- `constructor` links `new` and the corresponding instance type. `factory` links a synchronous factory. `instance` links an imported object directly. `type` registers an imported instance type for typed parameters and fields. Include the local files defining aliases, re-exports and custom factories in your pins.
- Generic SDK methods return a promise for the body. Set `"response": "data"` to indicate a response envelope. The `octokit` protocol already unwraps one `data` property and supports `.request("GET /repos/{owner}/{repo}", ...)` with an exact registered route. An ordinary JSON field named `data` is preserved for unwrapped SDKs.
- `paginate` and `paginate.iterator` accept a registered method reference, a literal route, or options from `.endpoint.merge(...)`. The analyzer records the pagination call once. It does not infer individual item reads from aggregated pages, callbacks or iterators.
- Octokit resolves `issues.createComment` and `rest.issues.createComment` on the same client. It also recognizes `repos.compareCommits` and `repos.compareCommitsWithBasehead` as aliases. For other names, add explicit paths to a binding, for example `"sdk": {"name":"billing","method":"v2.getInvoice","aliases":["legacy.readInvoice"]}`. Aliases remain scoped to that SDK. Competing bindings produce a gap.
- The analyzer checks import identity, immutable aliases and selected class fields. Type annotations and mappings are assertions by the registration author. The analyzer cannot independently verify the runtime server, plugin behavior or injected client. An observed write to an SDK object can suppress evidence for that SDK across the snapshot.

### Local SDK adapters and client properties

Prefer pinning the module that defines a local SDK constructor or type. When a reviewed dependency must stay outside the snapshot, `from` can bind one exact named import in one pinned file. For instance, if `src/app.ts` imports `Kit` from `./adapter`, the following source entry declares that `Kit` constructs the registered SDK.

```json
{ "from": "src/app.ts", "module": "./adapter", "export": "Kit", "kind": "constructor" }
```

This assertion does not authorize reading the omitted module. It applies only to that file, literal import path and export. The analyzer retains a missing-import diagnostic. If the module is present, its actual definitions take precedence.

If the client is a property on an imported type, use a `type` source with a single `member`. For example, this entry recognizes `tools.github` for a `tools: Toolkit` parameter. Other properties remain unbound.

```json
{ "module": "actions-toolkit", "export": "Toolkit", "kind": "type", "member": "github" }
```

### Wrappers and parallel requests

The tracer starts at a read of the changed field and follows the value back to a registered producer. It can cross a direct invocation of a named function or constant arrow, including an import from a pinned file. It checks up to eight argument alternatives. It stops at mixed unknown inputs, spreads, ambiguous references or a reassignment. An exported helper can also have callers outside the snapshot, so inferred parameter reads there are conditional.

Inline `.then()` callbacks receive the resolved value of a traced promise. An SDK envelope still needs `.data`, and a raw response still needs decoding. A rejection handler that can replace the result blocks tracing through the returned promise. Arbitrary callback dispatch, collection processing and application state stores remain outside the supported subset.

The analyzer follows local functions, constant arrows and pinned relative imports. It handles nested or renamed object parameters with inline types, simple interfaces, type aliases and `InstanceType<typeof Client>`. For an untyped private function, visible direct callers must agree on the SDK identity. Defaults, rest bindings and conflicting arguments can prevent a match.

Simple conditional expressions, two return arms and an uninitialized `let` assigned once in each arm of an adjacent `if/else` can supply more than one response. Literal arguments can select one arm. Otherwise both arms must trace to known producers. A fallback object or extra assignment blocks the inference. The analyzer keeps up to eight alternatives. A guard may also throw or return no value, `undefined` or `null` before a final return.

For a binding with an HTTP `origin`, ContractGuard can follow local functions and `this` methods that return a native `fetch` response or its decoded JSON. It associates the outer call with the registered origin, verb and route. Raw responses still require an awaited `.json()` before field reads. Request methods can be literal arguments or come from an options object. Arbitrary transports and spreads that could replace the method stay unresolved.

Template substitutions can fill path parameters, including a pair such as `{owner}/{repo}`. A configurable base with a known default, an optional transport falling back to native fetch, and a pagination loop's initial URL provide conditional evidence. Multiple compatible routes produce an ambiguity diagnostic. Later cursor URLs are unknown.

For a local client factory, a typed `ReturnType<typeof makeClient>` or a `Pick` of it can identify a helper returned by the factory. The analyzer verifies the actual transport and can follow `await response.text()` through `JSON.parse` into a `data` envelope. A leading validation check that throws on a failed anchored path pattern can establish how many segments a substitution contains. The analyzer never runs the pattern or the consumer.

Octokit detection also follows selected Probot event callbacks, typed getters and retained members of `Pick`, `Omit` and simple intersections. A private SDK parameter annotated `any` still produces a gap. A conditional match requires direct callers that all supply the same registered SDK. A single assignment can establish that SDK when it precedes the use in an enclosing block.

For a reviewed custom HTTP helper such as `request('/server/version')`, use `"request": {"file":"api.ts","function":"request"}` on the corresponding operation. This explicitly trusts the top-level function declaration to send the specified path and return decoded JSON. Only literal paths beginning with a single slash and statically known methods qualify. Verify the helper's behavior before registering it. Dynamic origins inside the helper may still produce diagnostics.

An awaited `Promise.all` with an array literal preserves each input's position, including skipped slots and nested object destructuring. A shadowed `Promise`, spread, mutation, default value or missing await can prevent a match. An unresolved input does not change the positions of the others.

## How to interpret the evidence

Add `--format json` to get the optional `impact` object, version 1. Each consumer has a repository label, a content revision when verified, a file count, `matches` and `unresolved`. Match the `fingerprint` to the original finding. Each match identifies a function, symbol, code snippet, operation, property path, tracing method and source location. Positions use one-based lines and UTF-16 columns in the pinned snapshot. Bracket keys point to the opening quote.

`conditional: true` marks a possible dependency on a branch or runtime configuration. These matches never become guard conflicts. When more than one source reaches the same read for the same finding, `alternativeSources` preserves the other source locations in one match.

For a field match, the optional `trace` array lists steps after `source` in data-flow order. Each step contains `action`, `file`, `line`, `column` and `function`. Actions include `then`, `decode`, `return`, `alias`, `tuple`, `unwrap`, `read`, `argument` and `parameter`. The steps contain locations only, so arguments and request payloads stay out of the trace. The main match stays at the read even if a later function throws. Follow `conflict.at` to the rejecting function. See the [two-file example](../fixtures/impact/flow/view.ts).

| Category | Evidence | Review action |
| --- | --- | --- |
| `guard-conflict` | A constant or directly traced parameter holding the changed primitive is immediately checked by a throwing `typeof` inequality. The new type triggers that branch. | Inspect `conflict.at`, `conflict.test` and the optional following arithmetic site. Confirm the failure in a consumer test. |
| `field-read` | Code reads the exact linked response property. | Check conversions, fallback behavior and validation. Reading a field alone gives no proof of failure. |
| `operation-call` | Code invokes a changed operation. Request changes get call-level evidence. | Check arguments and handling of statuses and formats at that site. |

The `via` field distinguishes `sdk-instance`, `pagination` and `request-wrapper` from `generated-client`, `generated-model` and `fetch`. Nested object fields follow the decoded JSON Pointer. The stronger guard classification is limited to `CG014` changes between number, string and boolean representations, including integers as numbers. It considers an immediate throw on a strict inequality or a disjunct that independently triggers it. Arithmetic requires a following return with a numeric literal and the same symbol.

| Status | Meaning |
| --- | --- |
| `analyzed` | The registered scan finished without a detected gap in the supported subset. |
| `partial` | Some evidence could not be traced or some snapshots failed. Inspect the reported gaps. |
| `unavailable` | No snapshot could be analyzed, the registration was invalid or the worker failed. |
| `not-applicable` | There were no findings to trace. Check the separate comparison status for incomplete analysis. |

Dynamic calls and keys, explicit `any`, missing imports, mutations, indirect transforms and exhausted budgets can produce gaps. Array element paths, non-JSON schemas, arbitrary data flow, reflection, custom path aliases and complex control flow are outside the supported subset. Unsupported patterns may also go undetected. A lack of matches gives no guarantee about callers.

## Snapshot and privacy boundaries

- The registration authorizes only named `.ts` and `.tsx` files below its directory. Use relative paths with forward slashes. Parent traversal, linked entries, declaration files and `node_modules` paths are rejected. Each pin is SHA-256 of UTF-8 source after CRLF-to-LF normalization. A mismatch invalidates that consumer. Its revision is SHA-256 of the JSON encoding of sorted `[path, pin]` pairs. Keep the reviewed registration with the report so the API mappings can be reproduced.
- The analyzer uses the [TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API) pinned to 5.9.3 with a read-only in-memory host. It parses registered files as modules, supports TSX and resolves relative imports against the verified set. It never executes consumer source, installs packages or loads consumer plugins or `tsconfig`. It does not run a full project type check.
- The worker has a ten-second deadline and a 256 MiB old-generation limit. Registration is limited to 64 KiB and eight consumers. Each consumer permits 64 bindings and 64 files, 256 KiB per file, 1 MiB of source, 80,000 syntax nodes, 24 tracing steps per expression, 500 matches and 500 gaps. Large or invalid inputs can make evidence unavailable.
- Keep reports private. They can contain source excerpts. `--explain` sends only the [anonymous finding evidence](explanations.md#what-leaves-the-machine) to Gemini. Consumer analysis runs locally after optional model requests. The GitHub workflow does not fetch downstream repositories or publish their source.

## Evaluate the analyzer

Run `npm run test:impact` for regression tests and `npm run evaluate:impact` for the [labeled evaluation](../tests/impact/evaluate.ts). A true positive requires the correct finding, operation, property, file, line, column, enclosing function, category and tracing method. An unexpected or duplicate match counts as a false positive. A missing expected site counts as a false negative.

The two local examples yielded 8 true positives, 0 false positives and 0 false negatives. Precision and recall were both 100% on these eight supported reads. Six same-name controls produced no matches. Seven unresolved diagnostics were reported separately, covering a missing import, a dynamic URL, a computed key, explicit `any`, an unsupported flow, mutation and an unresolved symbol.

The [Phase 7.4 regression evaluation](phase-7-4-evaluation.md) covers 45 repositories. A [separate test on 16 unseen repositories](phase-7-4-independent.md) found 43 of 139 labeled uses, including 5 of 29 response reads. [Phase 7.5](phase-7-5-evaluation.md) used these 16 projects during development and reached 127 of 139 uses, including 24 of 29 response reads. Of the 127 matches, 34 are conditional. All 16 scans report partial coverage. See [Phase 7.3](phase-7-3-evaluation.md), [Phase 7.2](phase-7-2-evaluation.md) and [Phase 7.1](open-source-evaluation.md) for earlier results.
