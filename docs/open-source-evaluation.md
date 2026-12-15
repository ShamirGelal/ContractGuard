# Consumer analysis on open-source repositories

This is the historical Phase 7.1 report. The commands below now run the current analyzer against the same label sets. See the [Phase 7.3 evaluation](phase-7-3-evaluation.md) for current scores and [the original baseline](../tests/impact/oss/baseline.json) for the historical counts.

**December 14, 2026 · Phase 7.1 · P7.1-20261214-01**

ContractGuard located **85 of 205 labeled uses (41.5% recall)** in 40 TypeScript files from 15 repositories. All 85 were in Immich. The 14 other projects produced no matches. A missing match is weak evidence about the safety of an API change.

| Group | Matched | Missed | Recall |
| --- | ---: | ---: | ---: |
| Immich's web and CLI clients | 85 | 10 | 89.5% |
| 12 projects using the GitHub REST API | 0 | 101 | 0% |
| Two other clients of the Immich API | 0 | 9 | 0% |
| **All reviewed sites** | **85** | **120** | **41.5%** |

No reported match landed on the 84 labeled negative controls. The reviewed set has zero unmatched predictions, giving 100% precision on the selected sites. Two positive labels were added after inspecting predictions. Precision on the original frozen labels was 97.6%. This is a deliberately selected benchmark of **two API families**, with incomplete project snapshots. It cannot estimate production accuracy across arbitrary applications.

## What the analyzer saw

| Application pattern | Matched / labeled | Evidence |
| --- | ---: | --- |
| Named SDK call | 57 / 57 | [Immich query calls](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/web/src/lib/queries/server-info.query.ts#L17-L64) import functions from the registered SDK. |
| Direct response read | 5 / 5 | [CLI asset upload](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/packages/cli/src/commands/asset.ts#L88-L89) destructures the SDK result. |
| Registered model parameter | 23 / 23 | [Album service](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/web/src/lib/services/album.service.ts#L219-L243) reads fields on an imported response type. |
| Octokit method | 0 / 62 | [Checkout](https://github.com/actions/checkout/blob/f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a/src/github-api-helper.ts#L101-L103) calls a method on a client instance. |
| Octokit pagination | 0 / 14 | [First interaction](https://github.com/actions/first-interaction/blob/a1db7729b356323c7988c20ed6f0d33fe31297be/src/main.ts#L62-L74) passes a method to a pagination helper. |
| Explicit request route | 0 / 1 | [Checkout](https://github.com/actions/checkout/blob/f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a/src/github-api-helper.ts#L146-L150) supplies the HTTP route as an argument. |
| Indirect response read | 0 / 40 | [Immich server info](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/packages/cli/src/commands/server-info.ts#L8-L24) destructures a `Promise.all` result. Other examples use helpers or Octokit's `data` envelope. |
| Dynamic fetch URL or local request helper | 0 / 3 | [Power Tools](https://github.com/varun-raj/immich-power-tools/blob/718bdeff5d9b6a2f7ab5d3c9ed2e7604440dacc5/src/pages/api/albums/merge.ts#L81-L104) assembles URLs. [Public Proxy](https://github.com/alangrainger/immich-public-proxy/blob/8529715818acca29aa2ad6d4e3228cf6f9c7b692/shared/src/immich/client.ts#L95-L99) calls a local helper. |

A model match links an imported type to an operation through registration. Multiple operations can return the same type. Excluding these 23 references leaves **62 of 182** call and response sites matched (34.1%). These scores measure traceability. They do not establish that any upstream project experienced a failure.

**Highest-priority improvement.** Trace Octokit instances through request methods, pagination and the response's `data` property. These patterns account for 101 missed sites. Keep client identity checks so an unrelated method named `get` cannot count. Then test tuple handling in `Promise.all`, which accounts for nine missed reads in the server info command. Reserve fresh repositories to evaluate any resulting changes.

## Reproduce the experiment

Run these commands from the project root after installing dependencies. Use `npm` in place of `npm.cmd` outside Windows.

```powershell
npm.cmd run --silent evaluate:oss -- --fetch --check
npm.cmd run --silent evaluate:oss -- --initial --check
npm.cmd run --silent evaluate:oss -- --json
```

The first command downloads only missing files from pinned GitHub commits and verifies the SHA-256 of every input. The cache is under `node_modules/.cache/contractguard-oss`. Run with `--fetch` again after `npm ci` clears it. Without that flag the evaluation runs offline. No third-party source is committed, imported as a module or executed. No credentials or Gemini requests are needed.

- `--check` compares the measured totals, pattern and rule counts, diagnostics and repository breakdown with the [current baseline](../tests/impact/oss/phase73.json). A difference warrants review, including improvements. Without `--check`, a successful measurement can include missed usages.
- `--initial` restores the original 13-project labels and mutation set. The default includes the audited labels and two follow-up projects.
- `--json` reports coordinates for each hit, miss, extra prediction and unresolved area. The output carries the source revision and local snapshot digest. No source excerpts are included.

## Source selection and scoring

The [manifest](../tests/impact/oss/snapshots.json) records the exact repository revisions, upstream license paths, selected filenames and byte hashes. The contracts came from [GitHub's 2022-11-28 REST description](https://github.com/github/rest-api-description/blob/0c949b6ae5e662b4f8bbb697f0a73bb543e400fc/descriptions/api.github.com/api.github.com.2022-11-28.json) and [Immich's OpenAPI 3.1 description](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/open-api/immich-openapi-specs.json). The versioned GitHub document exceeded the default parser size limit. Immich uses a newer OpenAPI version than the engine supports.

The [contract builder](../tests/impact/oss/contracts.ts) produces small OpenAPI 3.0.3 projections. It preserves selected methods, paths, and relevant response statuses, top-level field types and requiredness. It substitutes simple path parameters and response stubs, drops unrelated schema details and simplifies array items. The engine compares separate call and field mutations. All 122 expected findings on 91 operations passed checks for exact rule, operation, location and breaking classification. This verifies the injected scenarios, not full upstream contract support.

| Mutation | Sites matched / labeled |
| --- | ---: |
| CG001 remove a path | 36 / 55 |
| CG002 remove one HTTP method | 14 / 44 |
| CG003 require a new query parameter | 7 / 38 |
| CG012 remove a required response property | 5 / 13 |
| CG013 make a required response property optional | 8 / 17 |
| CG014 change a response field's type | 13 / 27 |
| CG016 allow a null response field | 2 / 11 |

The [runner](../tests/impact/oss/run.ts) uses the existing Phase 7 consumer worker. GitHub registrations use `https://api.github.com`. Phase 7 has no registration form for Octokit client instances. Immich's first-party code uses named SDK bindings and two explicit model mappings. The two external clients derive their deployment URLs at runtime. A reserved placeholder origin represents the unknown deployment, so those cases specifically probe unsupported dynamic resolution.

[Original labels](../tests/impact/oss/labels.json) and [follow-up labels](../tests/impact/oss/followup.json) use one-based line and UTF-16 column, pattern, upstream operation ID and optional property. Controls name an unrelated token. Call sites start at the call expression, field reads at the property token. A single statement can have separate evidence for a call and a field read. The [scorer](../tests/impact/oss/score.ts) matches the finding fingerprint, operation, property, site and evidence category. Duplicate or unexpected predictions count as extras. Every missed label counts against overall recall, including unsupported patterns. The selection does not exhaust all possible sites in the upstream projects.

The first run had 83 matches on 194 labeled sites, 111 misses, two extras and 79 controls. Both extras were [reads of the album ID in an SDK-typed parameter](https://github.com/immich-app/immich/blob/a24ee80125fa0450527b52065fc80d4c57e82e19/web/src/lib/queries/album.query.ts#L96-L99). The reviewed edition labels those two model references and adds nine uses and five controls from two further repositories. The analyzer was unchanged throughout.

## Repository breakdown

All 15 scans reported partial coverage. There were 454 diagnostics, including 294 missing imports, because the snapshots contain selected files. Diagnostics may overlap a usage or concern unrelated code. They are counted separately from missed sites.

| Pinned repository | Files | Matched / labeled | Controls | Diagnostics |
| --- | ---: | ---: | ---: | ---: |
| [immich-app/immich](https://github.com/immich-app/immich/tree/a24ee80125fa0450527b52065fc80d4c57e82e19) | 20 | 85 / 95 | 44 | 201 |
| [actions/checkout](https://github.com/actions/checkout/tree/f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a) | 2 | 0 / 5 | 0 | 27 |
| [actions/labeler](https://github.com/actions/labeler/tree/a12924890132b5b4f2332a8ca369c5f4bccc0a19) | 4 | 0 / 5 | 0 | 12 |
| [actions/stale](https://github.com/actions/stale/tree/6238f13463b150810b59a13e67ef5ebee7d09418) | 1 | 0 / 13 | 12 | 39 |
| [actions/first-interaction](https://github.com/actions/first-interaction/tree/a1db7729b356323c7988c20ed6f0d33fe31297be) | 1 | 0 / 3 | 0 | 11 |
| [peter-evans/create-pull-request](https://github.com/peter-evans/create-pull-request/tree/197560e40247a4a511e4a792e6dbcfbcabd37b03) | 1 | 0 / 31 | 9 | 15 |
| [peter-evans/create-or-update-comment](https://github.com/peter-evans/create-or-update-comment/tree/53bb879dae21b4ebf0fd46fa5f5d8759e0995e88) | 1 | 0 / 11 | 2 | 7 |
| [peter-evans/find-comment](https://github.com/peter-evans/find-comment/tree/22212692a65f6815a8ae74302d55e939da5a754e) | 1 | 0 / 1 | 0 | 1 |
| [softprops/action-gh-release](https://github.com/softprops/action-gh-release/tree/5a36e001e7b9eb3028ec19a661393b97f050f7ac) | 1 | 0 / 12 | 0 | 31 |
| [dorny/paths-filter](https://github.com/dorny/paths-filter/tree/f3360c560367c9daf72b88c0e6164162034c5721) | 1 | 0 / 1 | 5 | 21 |
| [changesets/action](https://github.com/changesets/action/tree/615034bb14e5d240e559f941ce9769beb5e14fb0) | 2 | 0 / 5 | 5 | 14 |
| [actions/dependency-review-action](https://github.com/actions/dependency-review-action/tree/789feb0d345fabae66e2f42aa6c3e49ff814c35a) | 2 | 0 / 4 | 2 | 18 |
| [release-drafter/release-drafter](https://github.com/release-drafter/release-drafter/tree/edddf1e8d377fc538e783e262a58c40e957d7f72) | 1 | 0 / 10 | 0 | 29 |
| [varun-raj/immich-power-tools](https://github.com/varun-raj/immich-power-tools/tree/718bdeff5d9b6a2f7ab5d3c9ed2e7604440dacc5) | 1 | 0 / 2 | 0 | 15 |
| [alangrainger/immich-public-proxy](https://github.com/alangrainger/immich-public-proxy/tree/8529715818acca29aa2ad6d4e3228cf6f9c7b692) | 1 | 0 / 7 | 5 | 13 |
| **Total** | **40** | **85 / 205** | **84** | **454** |
