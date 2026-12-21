# Phase 8 dashboard

For automatic PR ingestion and the hosted dashboard, see [Phase 9](history.md). This guide covers the local server.

## Run locally

Use the repository's Node 24.x toolchain. Install dependencies from the project root and start the server.

```powershell
npm.cmd ci
npm.cmd run dashboard
```

Open the **full private URL** printed by the terminal. The link grants access to this process's entire snapshot. Keep it private. Stop the server with Ctrl+C. To serve an existing build without rebuilding, run `node apps/web/server.ts`.

The default view runs offline comparisons of the course, billing and meter fixtures. Demo dates, repetitions and repository labels are simulated. Results, diagnostics, guidance fallbacks and consumer matches come from the existing engine and analyzers. The dashboard never requests a Gemini key or calls a model.

- Click a bar to see that day's scans. Gray marks indicate scanned days with zero findings. A blank day has no reports.
- In **Scan history**, filter by repository, inclusive local dates, completion state and finding class. Search repository names, file paths, PR numbers such as `#38`, or head SHAs. Select the contract name to inspect it.
- Open a partial meter scan. The policy reports an incomplete comparison even when individual changes are known to break compatibility. A review finding can also accompany a pass.
- Open the course type change. Under **Consumer matches**, expand the trace from the request to the field read and inspect the rejecting guard. Unresolved paths appear under **Coverage**. Empty evidence does not establish that callers are safe.

## Use your own reports

**Open reports** reads the selected JSON files in memory in this tab. The browser replaces the current selection and sends no file contents to the server. **Close reports** or reload to restore the server snapshot. Keep the original files for later sessions.

To maintain history across restarts, save each comparison under a fresh filename. This example uses the ignored `.contractguard/scans` folder. The first command that compares contracts exits 1 because it finds a breaking change. Run the remaining commands as well.

```powershell
New-Item -ItemType Directory -Force .contractguard/scans
npm.cmd run --silent compare -- fixtures/sample/course-v1.openapi.json fixtures/sample/course-v2.openapi.json --consumers fixtures/impact/flow/consumers.json --format json --output .contractguard/scans/course-001.json
npm.cmd run --silent compare -- fixtures/comparison/readings-v1.yaml fixtures/comparison/readings-compatible.yaml --format json --output .contractguard/scans/meter-001.json
npm.cmd run dashboard -- --reports .contractguard/scans
```

Use a dedicated trusted folder. Only top-level regular JSON files are considered. Restart to pick up new files. For GitHub, extract `contractguard-report.json` and optionally `contractguard-explanations.json` from the workflow artifacts. Give each file a distinct name if combining runs in one directory. Guidance attaches only to the matching target, run, attempt, contract path and finding fingerprint.

### Data limits

- The input budget is 100 files and 32 MiB per batch. The folder adapter counts unreadable, invalid, unmatched and over-budget files as skipped. The file picker rejects oversized batches. The importer validates displayed fields and supported versions. It cannot authenticate an artifact's origin.
- Each contract in a GitHub scan gets its own row and counts once toward the chart totals. Repeated files count again. CLI reports do not specify a repository or PR. They appear as **Local CLI**.
- New GitHub reports include the scan completion timestamp. CLI output and older artifacts use file modification times, which can change during copying or extraction.
- Contract links use the monitored root and exact base or head SHA. A deleted or missing file can return 404. Consumer registrations use content digests. A digest is displayed as text and never converted into a guessed Git commit.
- The UI displays the report's policy decision, hash and ruleset. Report v1 does not contain a waiver list. AI advice, consumer coverage and scan completion are independent of the compatibility field. There is no runtime traffic analysis.

## Local API

The server binds to a random port on `127.0.0.1`. It serves only the compiled dashboard and one immutable report collection. A fresh per-process token travels in the URL fragment. The client stores it in session storage, removes the fragment and sends `Authorization: Bearer <token>` on data requests. There is no CORS allowance or arbitrary filesystem endpoint.

| GET path | Success response |
| --- | --- |
| `/api/scans` | `{demo, skipped, scans: Summary[]}` sorted newest first. A summary contains an opaque ID, repository, contract path, time in epoch milliseconds, optional GitHub revision metadata, analysis, compatibility, decision, breaking count and review count. |
| `/api/scans/{id}` | `{id, repository, path, time, revision?, report}` with the original v1 report and optional v1 impact and v2 explanations. GitHub revision metadata contains `base`, `head` and `pull`. IDs are local to this process. |

The API returns 401 for missing or incorrect credentials, 403 for other methods or mismatched origins or hosts, and 404 for unknown resources. Responses disable caching. The client derives repository options and paginates the bounded summary list in groups of ten. Details are fetched on demand.

This is a single-user local adapter. Use a separate process and directory for each access boundary. Anyone with a process link can read every report in that process. The local server runs independently of the hosted API.

## Verification

`npm run test:dashboard` runs the adapter tests and `npm run build:dashboard` builds the React client. The optional browser check uses installed Chrome and a resolvable Playwright package. It runs against the existing build, starts a temporary loopback server and closes it afterward.

```powershell
npm.cmd run build:dashboard
npm.cmd install --no-save --package-lock=false playwright@1.62.1
node apps/web/browser-smoke.ts
```

Implementation references include [React createRoot](https://react.dev/reference/react-dom/client/createRoot) and [Vite production builds](https://vite.dev/guide/build).
