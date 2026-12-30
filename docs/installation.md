# Installation and local development

This guide sets up `dev-next` from a source checkout: requirements, the Python environment, configuration, the browser build, running, tests and local artifacts. [Using the dashboard](usage.md) describes the native screens; [the documentation index](README.md) lists API use and validation.

## Requirements

| Component | Required | Recorded environments |
| --- | --- | --- |
| Python | Standard CPython 3.14.10 or a later 3.14 maintenance release | Validated locally: CPython 3.14.10 with pip 26.3.1 on Windows x64 |
| ODBC driver | An installed SQL Server ODBC driver of the same architecture as Python | Validated locally: ODBC Driver 17.10.0006 |
| SQL Server | 2016 or later with the SSIS catalog (SSISDB): the native API SQL uses `DATEDIFF_BIG`, so 2016 is the minimum engine version | Validated locally: SQL Server 2022 16.0.1000.6. Observed in the real environment (25 November): SQL Server 2022, and SQL Server 2016, which works but whose support is not required |
| Browser | Baseline 2025: Chrome or Edge 143, Firefox 146, Safari 26.2 or later | Observed in the real environment (25 November): Chrome 158 and Edge 157 |
| Node and npm | Only to build the browser assets: Node 22 LTS, at least 22.12.0 and below 23, with npm 10 | Validated locally: Node 22.23.4 / npm 10.9.9 on Windows x64 |

The current native baseline (21–22 December 2026) is Windows x64 / CPython 3.14.10 / pip 26.3.1 / pyodbc 5.5.0 / ODBC Driver 17.10.0006 / SQL Server 2022 16.0.1000.6: the offline wheel install, `pip check`, the full test suite with the native SQL suites and the native API diagnostic passed. CPython 3.14.9 and 3.14.10 are security releases for the eMudhra CA incident; 3.14.10 also distrusts the compromised intermediate keys in `ssl`, which upgrading pip alone does not provide. The October baseline was CPython 3.14.8 with pyodbc 5.3.0, and 5.3.0 is the version the real environment ran with ODBC Driver 17; pyodbc 5.5.0 is pinned since 18 November 2026. Other SQL/driver/platform combinations require their own validation; the [legacy compatibility list](legacy.md#legacy-platforms) is historical. Production hosting is deferred.

## Create an environment

From the repository root in PowerShell, select the intended interpreter by its path and confirm that it reports 3.14.10 or later. The example assumes `.venv` does not exist; to rebuild an existing environment, remove it first or use a new ignored path for both creation and activation:

```powershell
& 'C:\Path\To\Python314\python.exe' --version
& 'C:\Path\To\Python314\python.exe' -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python -m pip check
```

On a POSIX shell, activate with `. .venv/bin/activate`. Recreate the environment whenever its base interpreter changes, including a 3.14 maintenance update. Pins cover Python packages, not interpreter/OS/ODBC versions or artifact hashes. Dependency updates require a clean install, `pip check`, tests, entry-point discovery and affected native checks.

The repository has two Python requirement files:

| File | Installs | Pinned by | Needed for |
| --- | --- | --- | --- |
| `requirements.txt` | Flask, pyodbc and tzdata with their dependencies | `constraints.txt` | Running the dashboard |
| `requirements-dev.txt` | Everything in `requirements.txt`, plus PyYAML, jsonschema, openapi-spec-validator and rfc3339-validator | `constraints.txt` and `constraints-dev.txt` | Running the full Python test suite. `tests/test_api_contract.py` (checks of `docs/openapi.yaml` and its examples) imports PyYAML, jsonschema and openapi-spec-validator: without these packages, test discovery reports an import error for that module. Without rfc3339-validator, the contract tests' date-time format checks fail. Not needed to run the dashboard |

A development or test environment installs `requirements-dev.txt` instead of `requirements.txt`; a server installs only `requirements.txt`.

For offline installation, download wheels with the target interpreter/platform while online, then install them into the fresh environment (for a development environment, use `requirements-dev.txt` in both commands):

```sh
python -m pip download --only-binary=:all: --dest wheelhouse -r requirements.txt
python -m pip install --no-index --only-binary=:all: --find-links wheelhouse -r requirements.txt
python -m pip check
```

Keep `.venv/`, `wheelhouse/`, private config and reusable temporary scripts ignored. A successful pyodbc import does not establish an installed SQL Server ODBC driver or catalog access.

## Configure

Copy the needed options from [defaults](../dashboard/config.py) into ignored project-root `config.cfg`, or select a private Python configuration file:

```powershell
$env:DASHBOARD_CONFIG = 'C:\private\ssis-dashboard-config.cfg'
```

Set `CONNECTION_STRING['main']` to the approved SSISDB connection using an installed matching-architecture driver and the intended SQL identity. Keep credentials out of Git and logs. List installed driver names with `python -c "import pyodbc; print(pyodbc.drivers())"`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `DEBUG` | `False` | Local debugging only |
| `TRUSTED_HOSTS` | `['localhost', '127.0.0.1']` | Non-empty list of accepted Host names (ports ignored; IPv6 literals unsupported). Other hosts get 400, blocking DNS rebinding. Add a name only for a reviewed proxy/host that serves it |
| `DISPLAY_TIMEZONE` | `Europe/London` | Loadable IANA zone for API buckets and offset-free fixed dates; Python looks in its zone search path first (`PYTHONTZPATH`, empty by default on Windows) and then in the pinned `tzdata` package, which a default Windows environment therefore relies on. The browser formats times with its own zone data, so the two can disagree for a zone whose rules changed between their releases |
| `AS_OF_DATE` | `NOW` | Default API upper creation bound; a fixed date/time must resolve to one instant |
| `HOUR_SPAN` | `24` | Default elapsed-hour window for the API and legacy pages; a positive integer no larger than `API_MAX_RANGE_HOURS`. Subtracted from `AS_OF_DATE` resolved to UTC, or from the current UTC time for `NOW`, it must not reach before `0001-01-01T00:00:00Z`; startup checks this |
| `DB_LOGIN_TIMEOUT_SECONDS` / `DB_QUERY_TIMEOUT_SECONDS` | `10` / `30` | Positive 32-bit integer driver limits; not an overall HTTP deadline |
| `API_MAX_RANGE_HOURS` | `744` | Maximum API creation-window span (project setting, not an SSIS limit; SSISDB keeps history for its `RETENTION_WINDOW`, 365 days by default). Raise it, for example to 4392 (about 6 months) or 8784 (a year), for longer ranges. An integer from 1 to 87,649,416 (the wire calendar, 0001–9999) |
| `API_MAX_TIMELINE_BUCKETS` | `1000` | Allowed range 1–1000 |
| `API_READINESS_TIMEOUT_SECONDS` | `2` | Allowed 1–2; caps both readiness driver timeouts without increasing lower global limits |
| `API_EVENTS_ENABLED` | `False` | Permit API event text/search for the configured SQL scope |
| `API_VALUES_ENABLED` | `False` | Permit API nonsensitive parameters and override metadata |
| `API_OVERRIDE_VALUES_ENABLED` | `False` | Permit nonsensitive override values; requires values enabled |
| `API_ACTIVE_ESTIMATES_ENABLED` | `False` | Show a typical duration and expected end for running executions on the detail page and overview rows. Each new running execution costs one read of every visible execution (no catalog index covers names or end times) |
| `API_ESTIMATE_CACHE_SECONDS` | `300` | 1–3600; how long the process keeps each running execution's estimate before reading it again |
| `LIVE_UPDATES_ENABLED` | `False` | Live updates (Phase 5): one SSISDB change detector per process (never in the debug reloader's watcher process) and the change stream `GET /api/v1/changes` as Server-Sent Events for loopback peers. Served only when [`runserver.py`](#run-locally) starts the app, which `/meta` then reports as `capabilities.change_stream`; `wsgi.py` and `flask run` never serve it. Not for shared hosting ([contract](API_CONTRACT.md#change-stream)). It replaces `CHANGE_DETECTION_ENABLED` and `CHANGE_STREAM_ENABLED`; a configuration that still sets either fails at startup |
| `CHANGE_DETECTION_INTERVAL_SECONDS` | `5` | Change detection interval, 1–300 seconds; after failures the wait doubles, up to 60 seconds or the interval if longer |
| `CHANGE_STREAM_NAMES_IDS` | `False` | Let `changes` frames name execution IDs; otherwise a frame for a batch with events asks for a refresh of everything shown |
| `CHANGE_STREAM_MAX_STREAMS` / `_LIFETIME_SECONDS` / `_HEARTBEAT_SECONDS` | `4` / `300` / `15` | Streams per process (1–64; more get 503 `stream_capacity`), stream lifetime (10–3600 s) and heartbeat (1–29 s, shorter than the lifetime and the 30 s progress deadline) |
| `API_CURSOR_SECRET_KEY` | `None` | Paging-cursor signing secret, at least 32 bytes; keep it private like the connection string. `None` uses a random key per process, so cursors fail across workers and after restart |
| `LOG_LEVEL` | `INFO` | Safe request/query events; validated Python logger level |

Legacy pages only (the native pages and the API ignore these, and the legacy pages get no further updates):

| Setting | Default | Meaning |
| --- | --- | --- |
| `EXECUTION_COUNT` | `1000` | How many recent executions the legacy lists show; API pages use their own 50/200 limits |
| `AZURE` | `False` | Show the legacy "Fork Me On GitHub" banner |
| `GOOGLE_ANALYTICS` | `None` | Google Analytics code for legacy page usage |

API capability settings require actual booleans. Sensitive values are always redacted. With `API_EVENTS_ENABLED = False` the native execution page cannot show event messages; its event counts and an "Error messages in legacy view" link then open the legacy event lists instead. These API flags do not change legacy page access. The 14 Stage C GET operations plus the separate operational server-label GET are implemented; [the contract](API_CONTRACT.md) defines their selectors, paging and response semantics. Browser identity/proxy headers do not grant access or change SQL identity.

Defaults load first. An explicit `config_path` takes precedence over `DASHBOARD_CONFIG`; absent both, optional root `config.cfg` loads independently of the working directory. Relative explicitly selected paths are relative to the `dashboard` package. A missing explicitly selected or malformed config fails startup. So does a `CONNECTION_STRING` that is not a mapping with a non-empty string `main`, or a `DEBUG` that is not a Boolean. A missing ODBC driver, a connection to a database without the SSIS catalog, or an SQL identity that lacks a permission on a catalog view is reported by the API as `database_configuration`; the native pages then say the server connection or permissions are not configured correctly, clear the previous data and stop automatic refresh instead of retrying. `/readyz` answers 503 for the driver or catalog cases. It reads only `catalog.executions`, so a permission problem shows there only when that view is affected: 503 when the view is not visible to the identity, 500 with that code when its read is refused; a denial on another view still leaves it ready. `create_app({...})` uses defaults plus the mapping and skips automatic file loading; `create_app({...}, config_path=...)` applies the mapping after that file.

## Build the browser assets

Frontend build tools are for developers only. Use **Node 22 LTS, at least 22.12.0 and below 23, with npm 10**; the last clean install and build used Node 22.23.4 / npm 10.9.9 on Windows x64 (21 December 2026); the D1a baseline was 22.19.0 / 10.9.3. `web/package.json` pins Vite 8.4.5, `web/package-lock.json` locks its dependency graph and integrity hashes, and `web/.npmrc` checks the supported engine range. No frontend framework or runtime package is installed.

From the repository root:

```sh
npm --prefix web ci
npm --prefix web run build
npm --prefix web test
python -m unittest tests.test_frontend_assets
python -m tests.source_size
```

`npm ci` replaces `web/node_modules/` from the lockfile. The source entries are `web/src/entry-overview.js`, `entry-execution.js` and `entry-history.js`, one per page, sharing `main.js` and authored `styles.css` and vanilla ES modules; the views of the Tree tab load `tree.css` with them. Production builds empty **only** `dashboard/static/app/` and generate `manifest.json`, hashed JS/CSS under `assets/`, `theme-init.js` and `favicon.svg`. They target Baseline 2025 browsers (Chrome/Edge 143, Firefox 146, Safari 26.2 or later) and bundle no third-party code, so no license notice ships. The entire generated directory is ignored by Git; track source, build configuration and the lockfile in `web/`. Rebuild before packaging and include the complete updated output in the prepared application delivery. Frontend source uses LF line endings across platforms. Other legacy static directories remain outside the build output.

**Application deliveries must include prebuilt `dashboard/static/app/` files alongside the Python application.** A source checkout requires the build commands above to produce them; deployment copying or archiving must retain the generated directory even though Git ignores it. Keep the previous delivery's files in `dashboard/static/app/assets/` until the pages opened before the update are closed or reloaded: their names contain a hash, so the two sets do not clash, and an open execution page loads the Tree tab's file only when the tab is first opened. Without it the tab asks for a reload. A build in the served directory empties it first. So build and test in a separate copy and add its new `assets/` files beside the old ones. Then switch the application's files and `manifest.json` together and restart the application: it reads the manifest for every page but keeps the templates in memory, and a new manifest with an old template can stop a page. Replace `manifest.json` by renaming a finished copy, so that no request reads half a file. Running the prepared application requires neither Node, npm nor `web/node_modules/`. The manifest maps each entry to its JS, CSS and imported chunks; each Flask shell loads only its own entry, preloads that entry's shared chunks and uses its static endpoint to add the deployment prefix. Generated asset imports use a relative base, so a mounted deployment does not need a separate frontend build. The shell also supplies prefix-aware application/API/execution-link bases as JSON. The development HTML is excluded from production output.

For source development, run Flask on `127.0.0.1:5000` as in [run locally](#run-locally), then in another terminal:

```sh
npm --prefix web run dev
```

Open [the development harness](http://127.0.0.1:5173/). Vite listens only on loopback, uses a strict port, serves native modules/HMR, and proxies `/api/v1/…` to `http://127.0.0.1:5000` with the path/query intact. The harness's metadata link checks that connection without SQL; its dashboard link opens Flask's built `/app/` page. To inspect changes in that page, rebuild and reload it; Vite's separate harness is for module/proxy development checks. No browser CORS setting or production Vite server is needed. HMR updates code; the overview's refresh controls update data. Stop each task-owned server with Ctrl+C when finished, and verify it exited.

`web/node_modules/`, npm caches and test evidence remain ignored. If a local npm cache is needed, pass `--cache .local/npm-cache` to root-level npm commands. Disposable build experiments belong under `.local/tmp/`; retain selected build hashes, sizes and logs under `.local/reports/frontend/`. Pin updates require a clean `npm ci`, rebuild, frontend/backend checks and review of the generated assets. See the [Vite backend integration guide](https://vite.dev/guide/backend-integration.html) for manifest semantics.

## Run locally

```sh
python runserver.py
```

Open [the native shell](http://127.0.0.1:5000/app/) after [building the browser assets](#build-the-browser-assets), [the legacy dashboard](http://127.0.0.1:5000/) or [API metadata](http://127.0.0.1:5000/api/v1/meta); [using the dashboard](usage.md) describes the native screens. `run.bat` runs the same script. By default it listens on `127.0.0.1:5000`; `SERVER_HOST` and `SERVER_PORT` change the address and port (PowerShell: `$env:SERVER_PORT = '5050'`). Like `flask run`, it reads `.env` and `.flaskenv` when `python-dotenv` is installed: the process environment wins over `.env`, which wins over `.flaskenv`, and `FLASK_SKIP_DOTENV` turns this off. Git ignores both files; keep them local and private. `runserver.py` (and `run.bat`) accept a `SERVER_HOST` only if every address it resolves to is loopback, and bind the address they checked, IPv4 when there is one (`localhost` usually binds `127.0.0.1`). Anything else (an empty value, a wildcard such as `0.0.0.0`, another interface, a name that resolves elsewhere or not at all) prints `SERVER_HOST='…' is not a loopback address. The development server listens on this machine only: use 127.0.0.1, ::1 or localhost (or unset SERVER_HOST, including in .env or .flaskenv).` and exits with status 1 before the detector or server starts. If you bind `::1`, open `http://localhost:5000/` where `localhost` reaches it: `[::1]` is not in `TRUSTED_HOSTS`. The Flask CLI is not checked this way: give it `--host=127.0.0.1` as below, since it otherwise honours `FLASK_RUN_HOST`. `runserver.py` is the only entry point that serves [live updates](#configure) (`LIVE_UPDATES_ENABLED`); `python -m flask --app dashboard:create_app run --host=127.0.0.1` serves everything else. The WSGI object is `dashboard.wsgi:app` (IIS dotted form `dashboard.wsgi.app`); a production launcher and any IIS or container configuration remain separate hosting work.

Missing, incomplete or invalid browser builds, including an entry that is not JavaScript, no stylesheet, or a referenced file of the wrong type, return an HTML **503 Application unavailable** with a legacy link and request ID on every native screen whose entry or shared files they affect (a build missing only the History entry leaves the Overview and detail working); building again repairs the page without restarting Flask. Legacy/API/health routes remain available without a frontend build. If JavaScript does not start, the page retains its reload/legacy guidance; disabled JavaScript also displays a dedicated message.

`/healthz` and `/api/v1/meta` use no database. `/readyz` performs one zero-row SSISDB dependency check, independent of visible row count. Readiness is not workflow or hosting acceptance. API errors use safe `application/problem+json`; successes and failures have no-store and a server-generated request ID. Invalid inputs and denied capabilities fail before SQL.

## Test and diagnose

Install the development requirements (see [the requirement files](#create-an-environment)) and run the Python suite with the standard library test runner:

```sh
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
```

The tracked suite is database-free and includes legacy pages, API routes, schemas/examples, inputs, typed serialization, cursor/redaction rules and fake-driver cleanup. Native SQL, actual reader sign-in and network checks have separate evidence in [acceptance](ACCEPTANCE.md). Local native helpers and evidence are under ignored `.local/backend-validation/`; do not treat their absence in a fresh checkout as a unit-test prerequisite.

The opt-in [native SQL suite](../tests/native/README.md) runs the query tests against a real SSISDB when `SSIS_DASHBOARD_NATIVE_TEST_CONFIG` names a configuration file; without it those tests skip.

```sh
npm --prefix web test
```

Use Node's built-in `node:test` runner for focused frontend checks; run the build first, as its packaging checks require the generated manifest, entry JS, its CSS, `theme-init.js` and `favicon.svg`, and no `LICENSES.txt`, since no third-party code ships. Request/metadata/display tests cover safe failures, exact wire values, timezone projection, cancellation, deadlines and manual retry. The native-fetch and Vite development/proxy tests own ephemeral loopback listeners and close them. Flask's existing unittest suite checks packaged manifest assets at root and a simulated `/dashboard` mount without SQL or Node. On an unbuilt source checkout the asset tests that need packaged files skip and the authored-size measurement still runs; a present but incomplete build fails. These tests do not establish browser interaction, independent-reader HTTP or real SSISDB acceptance; [frontend acceptance](ACCEPTANCE.md#browser-procedures) has the real-browser procedures.

Application logs emit `query_completed`, `request_completed`, `database_error` and `request_error`, correlated by `X-Request-ID`. Query timing includes acquisition through cleanup; request timing ends at response preparation. A successful `request_completed` is logged at WARNING with `reversed_timings` (a count) when it read rows whose end precedes their start (the count can include the one look-ahead row of a page). Logs retain resource/endpoint labels, outcomes, counts, SQLSTATE and bounded exception locations, excluding raw URLs, inputs, SQL, messages, values and diagnostic exception text. External host/proxy/access logs require separate validation. Explicit `PROPAGATE_EXCEPTIONS=True` with debug/testing restores local exception propagation; production retains safe responses.

## Local artifacts

All private tools, evidence and configuration stay ignored. Commit sanitized results to [acceptance](ACCEPTANCE.md); keep status in [progress](PROGRESS.md).

| Material | Location and retention |
| --- | --- |
| Python runtime and environment | `.local/python-3.14.10/` (CPython 3.14.10 x64) and the single `.local/venv314/` built from it with `requirements-dev.txt`, pip upgraded first. Rebuild that environment instead of adding another. |
| Working configuration, SSIS fixture and workstation recovery kits | `.local/backend-validation/dashboard.cfg`, `.local/ssis-fixture/` and `.local/recovery/<kit>/`. Keep their paths; they are not cleanup targets. |
| Offline npm cache | `.local/npm-cache/`, used by the frontend build verifier's `npm ci --offline`. Repopulate it from the lockfile instead of letting it accumulate. |
| Reusable helpers | `.local/tools/`; related native probes stay together in `.local/backend-validation/tools/` for shared imports. |
| Disposable experiments, extracted copies and intermediate output | `.local/tmp/<task>-<run>/`; remove after selecting useful evidence. |
| Selected native evidence | `.local/backend-validation/runs/<milestone>-<UTC>/`; retain inputs/source version, outcomes, raw measurements and limitations together. |
| Closed historical evidence | `.local/backend-validation/archive/`; ZIP archives retain original bytes and a per-file SHA-256 manifest. |
| Offline reports and cleanup receipts | `.local/reports/<topic>/`; keep one current summary and the evidence it references. |

Create output directories in the probe's execution entry point, not during shared-module import. A running task puts `.active` in its temporary directory and removes it only after owned processes have exited. Check ownership before cleanup; markers do not discover unmarked legacy processes. Do not reuse another task's output directory or classify a run as failed merely because its filename says `fixtures`.

Use `.local/venv314` or another verified environment. Contract tools use the checked-in `requirements-dev.txt` / `constraints-dev.txt` and `python -m unittest tests.test_api_contract`; do not maintain another `pip --target` package tree or regenerate the current contract from an old draft-authoring script.

### Cleanup and recovery

The ignored helper below is available in this working copy. It needs only Python's standard library and is not a fresh-checkout prerequisite. From the repository root:

```powershell
$pythonExe = '.local/venv314/Scripts/python.exe'
& $pythonExe -B .local/tools/organize-local.py --preview
& $pythonExe -B .local/tools/organize-local.py --apply PATH_TO_PRINTED_PLAN
& $pythonExe -B .local/tools/organize-local.py --index
& $pythonExe -B .local/tools/check-docs.py
```

The default preview selects bytecode caches, unmarked temporary output and empty native-run directories. Apply checks the absolute root, rejects links/junctions, and rejects files added or changed since preview. It never automatically removes a nonempty evidence run, environment, configuration, tool or report. `-B` avoids recreating bytecode during short maintenance commands.

For milestone closure, review completed runs and their references first. Put selected directory names in an ignored JSON list and pass `--preview --archive-runs PATH_TO_LIST`. Keep active runs, current acceptance/workload inputs and hard-coded tool inputs unpacked. Apply writes and reads back the ZIP, verifies every SHA-256 and rechecks originals before removing them. A new preview is required after source changes; an interrupted apply may leave both an archive and originals for inspection.

The local `backend-validation/runs/INDEX.md` distinguishes unpacked and archived evidence. Restore one run to its original path before using a historical helper:

```powershell
& $pythonExe -B .local/tools/organize-local.py --restore PATH_TO_ZIP RUN_DIRECTORY_NAME
```

Restore verifies hashes and refuses to overwrite changed content. Retain the ZIP for the other runs. Historical reports keep their original paths and dates; archive location does not change a validation result. Keep older one-off migration/verifier scripts with their dated records, not as current workflow entry points.
