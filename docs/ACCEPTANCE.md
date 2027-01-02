# Acceptance

Procedures and recorded results for the API, the browser screens, the legacy backend and the environment gates. [Progress](PROGRESS.md#acceptance-gates) owns the status of each gate; [the contract](API_CONTRACT.md) and [architecture](ARCHITECTURE.md) define expected behaviour. The full text of this material before the 4 December 2026 compaction is in Git: `718fb00:docs/API_ACCEPTANCE.md`, `718fb00:docs/FRONTEND_ACCEPTANCE.md` and `718fb00:docs/BACKEND_CHECKLIST.md`.

Use `PASS` only for the exact condition observed, `FAIL` for a behaviour mismatch and `NOT RUN` when the required browser, identity, fixture or condition is unavailable. A simulated event, a synthetic fixture or administrator impersonation is useful evidence of its own kind; it does not stand in for a real hidden tab, a restored cache entry, an actual reader sign-in or a production host. Keep private evidence in ignored dated runs under the [local-artifact rules](installation.md#local-artifacts) and publish only sanitized outcomes.

## Environment gates

| Gate | Required condition | Procedure |
| --- | --- | --- |
| C8.3 reader API HTTP | An actual approved Windows-reader session and the intended SQL connection. Repeat visibility, hidden-versus-absent and timing checks under that process identity. A browser login alone does not change SQL identity. Keep credentials out of chat and tracked files. | [Reader reference](SSIS_FIXTURE_PROJECT_GUIDE.md#reader-permissions-and-sign-in-reference), [shared checks](#shared-boundary-checks) |
| Reader SHOWPLAN | The permission already exists for the tested scope; never add grants to pass the check. | [SQL diagnostics](#sql-diagnostics) |
| Real active / Scale Out | Representative catalog data with the required identities and coverage. | [Fixture guide](SSIS_FIXTURE_PROJECT_GUIDE.md) |
| OBS-02 | An isolated, attributable native cleanup failure whose correlated `query_completed` event carries the failure stage and the cleanup flag. | [Legacy and backend checks](#legacy-and-backend-checks) |
| R-08 remainder | A login without SSISDB access, an offline or restoring database after connect, a Windows reader of the real environment serving the API, in an isolated test environment. Compare API errors and the rendered recovery. | [Failure mapping](#legacy-and-backend-checks) |
| Hosting, production streams, cutover | Hosting must first be resumed; then the actual identity, proxy, HTTPS and capacity environment. | [Hosting checks](#legacy-and-backend-checks), [production streams](ARCHITECTURE.md#production) |

No browser procedure closes the SQL/WSGI/network distinction; the [workload protocol](#workload-protocol) governs those measurements.

## Next run in the real environment

Start with the [0.8.5 checks](#real-environment-chrome-on-085-31-december-2026), the [0.8.4 checks](#real-environment-chrome-on-084-30-december-2026) and the [0.8.3 browser checks](#real-environment-browser-checks-29-and-30-december-2026). Earlier runs include the [28 December browser results](#real-environment-browser-run-28-december-2026), [29 December package files](#real-environment-package-files-29-december-2026) and [SQL and dial checks](#real-environment-sql-and-loop-dial-29-december-2026) for 0.8.2. The [10 December](#real-environment-browser-run-10-december-2026) and [11 December](#real-environment-follow-up-11-december-2026) runs used 0.6.8. Repeat passed cases only where a change of build, data, identity or browser warrants it. Use the [evidence template](#evidence-template) and keep names and error text out of the record.

The 10–11 December environment included Windows 11 Enterprise 25H2, Chrome and Edge 158, CPython 3.14.10, ODBC Driver 17, an administrator connection to SQL Server 2016 (`13.0.6500.1`, compatibility level 130), and 135 executions with recorded steps since 1 January 2026. The user planned to move that server to SQL Server 2022 at level 160 (11 December). The 29 December script still reported the same engine build and compatibility level.

### 1. Update and start

1. Close or reload the pages opened before the update. Update the checkout, run `python -m pip install -r requirements.txt` (click changed) and [build the browser assets](installation.md#build-the-browser-assets) or copy a finished build.
2. The configuration needs no change since 0.6.8. `runserver.py` now refuses a `SERVER_HOST` that is not a loopback address; without one it uses `127.0.0.1`.
3. Start it and check that the header shows the new version and the status says **Live** (**Polling** with `LIVE_UPDATES_ENABLED` off).
4. Note the browser version and, if the server was upgraded, its version and the compatibility level of SSISDB.

### 2. Queries in SSMS

The queries and their notes are kept outside the repository (`.local/reports/office-queries/`). On the test catalog of the real environment all errors had message type 120 and the largest execution had 363 steps (29 December); no property overrides and no execution with an end before its start were visible (30 December), so both browser checks remain NOT RUN. The production server has not been checked. Collect [plan age](#plan-age-of-a-slow-parameters-page) only while Parameters is slow.

### 3. Remaining screen checks

The 28 December run covered all four status boxes, refreshes, column sorts, paging, date ranges and timeline intervals, large and small trees, parameter filters and sorts, Events search, History and the usual desktop layout. The following checks need more evidence.

| Screen | Try | Expected |
| --- | --- | --- |
| Overrides | An execution with recorded overrides | Property reverses the order. If there are multiple pages, Next preserves the order and a new sort returns to page one. |
| Overview | An execution that ended before its recorded start | Both timestamps remain available in detail and the duration is unknown. |
| Tree | A failure inside a loop and a handler on a step with `.EventHandlers[...]` in its path | **Failed iterations only** leads to the failure. The handler belongs to the right step. |
| Tree, dial | A loop with a failed iteration | Opens at the first failure. Previous and next failure reach the expected iterations. |
| Tree, **Show errors** | Compare a failed step inside a loop with SQL | The Events path and count match the step and its descendants |
| Tree, **Package file** | A file saved by SQL Server 2014 | Check class names, positions, constraints and results |
| Tree, size | Repeat on a larger execution if the query finds one beyond 363 rows | Opens and closes promptly, **Expand view** fills the window and Escape leaves it |

### 4. Only if an execution is running

Do not start a shared package for this. The Overview marks the changed row (O10) on page one and on a later page (R-01), and shows elapsed and typical time when estimates are on. In the open execution, the Tree tab gains steps without losing the selection, **Pause** holds through a hidden tab ([VIS-03](#vis-03-pause-and-nonretryable-stopping)), and when it ends the page refreshes once, says **Ended** and hands the focus of **Pause** to **Refresh**. A status that changes during a read (N-01) counts only if it was observed.

### 5. Needs another account or more time

- **An account without administrator rights:** the first and next page of the Overview, History, Parameters and the Tree tab, their times, and that it sees only its own folders ([C8.3](#environment-gates)). This is the case that most SQL changes since 0.6.8 were made for.
- **After the server upgrade:** the times of the Overview and History again, and the plans and reads of the page counts as the catalog grows ([plan reuse](#earlier-results)).
- **A real screen reader:** the status line and the progress of a refresh (N-10), and the sortable headers.

A page restored from the back/forward cache ([CACHE-01](#cache-01-retained-document-return)) is not on the list: Chrome and Edge keep no page with `no-store`, so it cannot occur there today.

## Browser procedures

### Prepare a run

1. Use the packaged build served by Flask at `/app/`, not the Vite harness ([run locally](installation.md#run-locally)). Reuse an attributed healthy preview or start one owned loopback process and record its PID, port and shutdown.
2. Use an ordinary browser that can really hide and restore a tab. The floor is Chrome/Edge 143, Firefox 146, Safari 26.2; an older version is unsupported, not a failure. For corporate acceptance use the real managed profile. An in-app browser run does not establish other environments.
3. Use a visible cohort with at least two pages; record bounds, order and size privately. Keep native SSISDB and synthetic results apart.
4. Capture API request order, times, statuses and request IDs. A normal Overview cycle is one execution page, then one summary with the returned bounds, then the timeline only when open.
5. Prepare isolated fixtures for a delayed list, delayed summary, summary-only retry, transient failure, denial and expired cursor; a missing fixture leaves its subcase NOT RUN. Never revoke real permissions or disturb a shared service.
6. Record each case with the [evidence template](#evidence-template).

An optional console observer records real lifecycle events without changing state:

```javascript
(() => {
  const record = (event) => console.info('frontend-acceptance', JSON.stringify({
    at: new Date().toISOString(),
    timeOrigin: performance.timeOrigin,
    event: event.type,
    visibility: document.visibilityState,
    persisted: 'persisted' in event ? event.persisted : null,
  }));
  document.addEventListener('visibilitychange', record);
  window.addEventListener('pagehide', record);
  window.addEventListener('pageshow', record);
})();
```

Inspection itself can affect cache eligibility; record how evidence was collected and never remove cache or access policies to obtain a pass.

### VIS-01: idle hide and return

With production scheduling and auto refresh on: wait for a cycle, hide and return several times before the displayed next refresh, then stay hidden past it and return; also press Refresh while a return timer is pending.

**Pass:** no cycle starts while hidden; an early return makes no request and keeps `lastCompleted + delayMs` (including backoff); a late return starts exactly one cycle for the current page; manual Refresh is immediate and replaces the timer. With live updates on, early and overdue are judged against `lastCompleted + delayMs` as recomputed when hiding ends the stream's coverage: the interval instead of the 5-minute calibration, still stretched by a slow read and by a failure's backoff. After a fast covered read (a 30 s delay) a return 45 s later is overdue; after a 10 s read (a 50 s delay) it is early. The return's new or joined stream also sends a `resync`. An early return then makes no read when the page's last full read reflects the `resync` position and exactly one otherwise; an overdue return makes its one regular list/summary cycle: a `resync` that arrives before that cycle begins adds nothing (one regular read, no extra read), and one that arrives while it runs adds none when the cycle reflects it and exactly one more cycle when the position is after it or cannot be compared (a response or the frame without a position, another detector run, an Overview first page with an open-ended window whose end the browser fixed); check reflected, after and not comparable, and the order of the `resync` and the cycle. Run the case with live updates off as well. Without real hidden/visible events the case is NOT RUN.

### VIS-02: hide and return during work

With delayed list and delayed summary fixtures: hide during the pending read and return before and after it completes; repeat rapid switches, a delayed summary retry and an initial or selection load.

**Pass:** one resource request at a time; work active on return finishes without an extra resync and schedules normally (with live updates on, a fresh or join `resync` arriving during that read queues exactly one follow-up read when its position is after that read's position or cannot be compared with it, and none when that read reflects it); work finished while hidden follows VIS-01's rule; an old response cannot affect a new selection.

### VIS-03: pause and nonretryable stopping

Pause, hide and return past the interval, refresh manually, resume. On a genuinely running execution detail, also pause and keep the tab visible past the interval before the manual refresh and resume (a controlled running fixture is labelled separately; without a native running execution that case stays NOT RUN). Then let an isolated denial stop automation, hide and return, and recover through the explicit action.

**Pass:** pause survives hide/return and manual refresh; resume starts one refresh or joins active work; denial clears protected data and does not restart on return.

### CACHE-01: retained-document return

Open a deeper Overview page, pause, follow an execution link and go Back; repeat with auto refresh on and from execution detail (with a section fragment).

**Pass:** `pageshow.persisted: true` is followed by one reload; the new document loads the URL selection at page one with the history entry's pause (and the fragment's tab on detail). An ordinary fresh Back is recorded separately and does not pass this case. The shells are `no-store`, so the retained path may never occur.

### BROWSER-01: target environment

Run in the actual corporate Edge/Chrome and each other browser in use.

| Area | Expected |
| --- | --- |
| Startup and links | Packaged assets load directly and under a prefix; deep selections reload; generated links keep the prefix. |
| Selection and paging | Canonical names survive unchanged closes; folder changes clear project; the exact Package item applies with Enter/Apply and survives other changes; server order and cursors are used; CR/LF, Unicode and markup render literally. With estimates on, a running row reads "Elapsed: … · typical …" with the sample count and expected end in its title. |
| Keyboard and refresh | Tab order works; busy actions send nothing; completion does not take focus the user moved. |
| Layout | 1280/768/360 px and zoom: readable labels, reachable controls, table overflow inside its own region. |
| Failure and recovery | Transient failures label retained data; denial clears it; retries keep the scope without loops; request IDs wrap. |
| Lifecycle | VIS-01–03 and CACHE-01. |

### Screen checks

Regression checks for each screen, at root and under a prefix, about 1280/800/375 px, with keyboard and pointer. Record native and fixture results separately.

**Overview**
- Created presets (24h, 7d, 30d, Today; 180d only when `API_MAX_RANGE_HOURS` ≥ 4320) apply in one click with a relative URL token; refreshes re-anchor on server time. Custom range: date-only includes both dates, timed ends are exclusive, repeated wall times need an occurrence, skipped ones fail locally. While a read is pending, Custom prefills from the page on view, else from the bounds the pending or failed read sent, else blank.
- Status is a draft until Done, outside click or Tab out; Escape discards it and refocuses the trigger. A click on a card, scope link or header while a draft is open applies one merged change. Reset keeps scope, order and size.
- Summary cards keep the all-status cohort and keep focus while loading; Other shows the remainder and disappears (focus to Total) when it reaches zero.
- Headers sort on the server with correct `aria-sort` (IDs, times, durations, counts start descending; names and status ascending); unsorted header buttons show a faint ↕, their target spans the header's height, and sortable tables' captions say they sort by column header; no table has a Sort select, and a link naming an order without a column (Ended, Environment, Logging level) still loads it with no header marked. Page sizes 25/50/100/200 plus a URL limit such as 37.
- ID and package links open the same detail with the applied selection as context, also with an open Status draft; folder/project links apply exact scope.
- Timeline: starts closed and adds no read until opened; Day/Hour buckets and stacks match the table alternative; Hour is disabled when the range exceeds `API_MAX_TIMELINE_BUCKETS`; keyboard moves between buckets; Enter or Show this bucket applies a clamped custom range; refresh keeps the selected bucket, focus and scroll; DST days, partial edges and the 1,000-bucket maximum render correctly.

**Execution detail**
- One base read plus the active tab's read per cycle; without a fragment a failed execution opens Events/Errors when events and the errors kind are available, otherwise Executables; valid fragments win, invalid ones fall back without disabled requests.
- Tabs: one panel at a time, arrow/Home/End keys skip disabled tabs, fragment changes replace history. Count links select Events with their category, clear search and focus the tab.
- An ended execution: no automatic reads for at least 70 s, the status shows Ended and Pause is hidden, and manual Refresh and section actions still work. A real hide and return makes no automatic read, while a reload refetches once. A running-to-ended transition stops scheduling after that cycle, and a focused Pause hands focus to Refresh.
- Disclosures keep column widths and their open state, node and focus through refresh; long content scrolls inside `min(18rem, 50vh)`.
- Executables: every column header orders the table (Statistics ID, Executable by name, Started, Ended, Duration, Result by code), a second press reverses it; missing values come last in either direction; a new order from a later page starts at page one, and an expired name cursor resets once to page one in the same order.
- Package calls: the Package, Started, Ended, Duration and Recording headers order the table, a second press reverses it; missing names, ends and durations come last in either direction; an expired name cursor resets once to page one in the same order.
- Executables and Package calls: separate Started/Ended columns, exact IDs and paths, distinct result vocabulary, pairing shown as recorded/unconfirmed, unidentified coverage visible on every page.
- Events: category applies at once with the applied search; Enter/Search applies the literal search; full-source matches beyond the truncated prefix appear; Reset keeps sort and size. With events disabled, zero `/events` requests.
- Parameters: open ordered by object type then parameter ID; the Parameter, Scope and Type headers order by name, scope or data type in either direction, and a scope preset keeps the order; `scope`, `sql_type` and the order are bound to the cursor; inline true-flag chips; sensitive, redacted, NULL, empty and truncated values distinct; a value that becomes redacted leaves no plaintext in the DOM. With values disabled, zero `/values` requests.
- Overrides: open ordered by property path; the Property header reverses it; a new order from a later page starts at page one, Next continues in that order, and an expired path cursor resets once to page one in the same order; with `override_values` off, nonsensitive values are policy-redacted while metadata stays.
- History tab and page: the Execution, Created, Started, Ended, Duration and Status headers order the table (times and durations newest or longest first, Status by code ascending), a second press reverses it; missing starts, ends and durations come last in either direction; a Custom draft open during a header press goes out with that order.
- History tab: requests every known status; current row marked; presets, Custom draft, direction, size and paging; estimates and actual timing kept apart; a global 404 leaves the base detail. The chart plots the loaded page in creation order, adds no requests and keeps a selected or focused point across refresh.
- With estimates on, a running execution's summary shows Typical run with mean, expected end and sample count, never a percentage.

**Standalone History**
- `/app/history` without scope makes no history request until Load history; one server-label read whose failure does not block or retry.
- Exact names and LIKE patterns (`%`, `_`, brackets, `*`); each mixed-package row shows its package and its own estimate. URLs hold only validated selections.
- Retry returns focus to the section toggle or table region.
- Legacy history bookmarks convert to LIKE history with explicit 2/7; separator names use the strict query aliases.

**Live updates**
- Each page's status label shows Live, Connecting, Reconnecting, Polling, Paused, Retrying, Stopped (and Ended or Refresh failed on detail); several tabs share one stream; a change refreshes Overview and History within the budget; a stale detector turns pages to Polling and back to Live after the probe.

**Layout stability:** `.local/tools/layout-shift-probe.js` with a 400 ms delay on same-origin API fetches: refreshes move no anchor; section reloads keep their area; painted initial-load CLS stays near the recorded 0.0023.

### Computed-style comparison

For a change to `web/src/styles.css` or `web/src/tree.css` meant to look the same (the `/css-tidy` skill automates this):

1. Build the baseline and keep its two stylesheets outside the build folder; build the candidate; copy the baseline sheets into the ignored `dashboard/static/app/` and reload.
2. On each page and state, fetch the baseline sheets first, then in one synchronous step record `getComputedStyle` for every element and its `::before`/`::after`, disable the page's stylesheets, adopt the baseline of those that the page has loaded, in their order (the Tree tab's comes with its views; `CSSStyleSheet.replaceSync`, `document.adoptedStyleSheets`), record again and restore.
3. Prove the method with a positive control rule appended to the baseline.
4. Cover Overview (timeline, disclosures, a picker open), every detail tab with disclosures open, and History (chart and suggestions open), at about 420, 700, 790, 1067 and 1400 px in both themes (`data-theme`).
5. Repeat Overview with `prefers-reduced-motion: reduce`, `forced-colors: active`, during a slowed refresh, and with a coarse pointer.
6. Expect zero differences or name each accepted one. Remove the baseline copy before measuring size, and rebuild before shipping.

### Page load baseline

Tools in the ignored `.local/tools/load-baseline/` drive headless Chrome or Edge against the packaged build at `/app/` with the local SSISDB: per page cold and warm, 5 runs each (median), locally and throttled (20/10 Mbit/s, 40 ms), with requests, bytes, DOMContentLoaded, load and first data; the Overview → execution → History → Back navigation; and executed-JS coverage. Re-run after any change to the build shape. On 1 December 2026 the per-page split (`42ace55`) cut packaged initial loads from 58,264 B to 37,220 / 40,988 / 33,081 B and cold asset bytes by 32–46 %. Evidence: `.local/reports/frontend/20261201-load-baseline/`.

### Evidence template

```text
Case ID / subcase:
Result: PASS | FAIL | NOT RUN
Date/time (UTC), tested revision and asset hashes:
OS, browser version/profile, application mount:
Data source: native | synthetic; approved visibility scope:
Setup and actions:
Actual visibility events / pageshow.persisted (when applicable):
Request sequence, timing, statuses and request IDs:
Observed selection/page/pause/focus/scroll before and after:
Evidence file paths:
Difference from expectation or missing environment/fixture:
Owned tabs/processes/ports and verified cleanup:
```

Close owned tabs and previews, verify process exit and port release, then remove the run's `.active` marker.

## API

### Operation matrix

Every row requires no-store JSON, a server-generated request ID and the documented schema. [Shared acceptance tests](../tests/test_api_acceptance.py) check this inventory against OpenAPI and exercise shared validation, methods, failure mapping and capability guards; resource tests own ordering, precision, cursors and redaction. All rows passed WSGI and native SQL checks locally.

| Operation | Accepted behaviour | Native check |
| --- | --- | --- |
| `GET /api/v1/meta` | Limits, vocabularies and effective capabilities; no connection or server identity | Flags and the twelve sorts; zero queries |
| `GET /api/v1/server` | Server label under the configured identity; no secrets; 5 s driver limits | Same label as legacy; isolated failure; one query |
| `GET /healthz` | Process health independent of SSISDB | Healthy during a database timeout; zero queries |
| `GET /readyz` | One zero-row catalog query with a 1–2 s cap; no diagnostic text | Ready, timeout, recovery |
| `GET /api/v1/folders` | Visible folders with visible projects, keyset pages | Full collection against the catalog |
| `GET /api/v1/projects` | Exact folder scope, literal wildcard characters | Hidden and absent names give equal empty collections |
| `GET /api/v1/packages` | Current-version packages of an exact visible project | All visible project chains matched for the administrator and both readers. For the restricted reader, per-row visibility in a 20,000-package project costs about 2 million reads per statement (fence 8.6 s, page 10.1 s), beyond the browser deadline; end-to-end timing NOT RUN |
| `GET /api/v1/executions` | Creation-time `[from,to)` cohort including unstarted rows; NULL timings; global orders before paging | Full ID traversal against independent SQL |
| `GET /api/v1/metrics/summary` | All statuses in the same cohort | Counts against the independent cohort |
| `GET /api/v1/metrics/packages` | One row for each package of the same cohort, its last run, counts of all and failed runs; numbered pages | Rows, counts and every order against an independent grouping |
| `GET /api/v1/metrics/packages/recent` | The newest 20,000 executions before the period's end (for a reader with rights on single ones, the newest 20,000 IDs) and the whole period | Latest runs, typical durations and packages without a run against the same grouping |
| `GET /api/v1/metrics/packages/errors` | Off by default; at most 20 executions; the first error, cut at 1,300 units | First `OnError` row of each log; a hidden ID has no entry |
| `GET /api/v1/metrics/timeline` | Zero-filled IANA calendar buckets over the creation cohort | Each bucket against grouped timestamps |
| `GET /api/v1/executions/{id}` | Lookup independent of the overview range; one conditional event-count aggregation | Five event categories against independent SQL |
| `GET /api/v1/executions/{id}/executables` | Statistics identity; nullable timings; separate result codes | Full traversal against the statistics view |
| `GET /api/v1/executions/{id}/children` | Exact invocation observations; ambiguous ends stay incomplete; unidentified starts are unknown coverage | Start IDs and coverage against raw start events |
| `GET /api/v1/executions/{id}/events` | Off by default; literal full-source search, categories, bounded text | Category traversals against raw events; hidden/absent give equal 404 |
| `GET /api/v1/executions/{id}/values` | Off by default; separate parameter and override pages; sensitive always NULL | ID inventories and markers without reading sensitive values |
| `GET /api/v1/history` | Exact or explicit LIKE scope, bounded ID pages, estimates from the five latest prior visible successes of each row's exact package | Exact and mixed-package traversal against an independent estimate oracle |

### Shared boundary checks

The [tracked tests](installation.md#test-and-diagnose) cover every GET's invalid, duplicate and empty inputs, body rejection, 405/Allow, no-store and request IDs, driver-error mapping and zero-SQL capability guards; contract tests validate OpenAPI and its examples. Every bind marker needs an explicit SQL type declaration before optimized NULL binding. Database-free tests do not prove SQL semantics, permissions or timeouts; reader `EXECUTE AS` checks prove SQL scope, not Windows sign-in or TCP HTTP.

Query budgets: metadata and liveness zero; readiness, summary, timeline and each packages read one; detail two; navigation, execution and history first pages at most two; observation and value first pages at most three. With `API_ACTIVE_ESTIMATES_ENABLED`, detail and an execution page add one estimate read when they hold uncached active rows. Hidden or absent execution-scoped requests stop after one lookup.

### Workload protocol

Measure on the existing private validation configuration and public SSISDB views. Record interpreter, driver, server, source counts, SQL identity and visibility, capabilities, UTC window, revision and sample order in ignored evidence; publish sanitized counts and timings only. Change no SQL settings, data, permissions or shared caches.

- **Cases:** meta, live, ready; the execution page (`limit=50`) by ID, created time, duration and error count; folders; projects; summary; hourly timeline; detail; executables; children; events first and next page; parameters; overrides; history; an empty window. Pick the successful execution with the most child starts and reuse its creation day as the window. A missing source example is NOT RUN, never an empty pass.
- **Warm sampling:** one process, two untimed requests per case, then 100 serial round-robin rounds; report median, nearest-rank p95 and maximum per case.
- **Fresh client:** five new processes per operation; report each first request and client setup separately; no cold-cache claim.
- **Driver phases:** time acquisition, setup, execute, fetch and each close; the rest is a labeled residual.
- **Request boundary:** `test_client.get` through response completion excludes TCP, proxy, browser and host costs; the network target needs separate HTTP evidence.
- **Checks:** schema, no-store, request ID, row limit, query budget, response bytes and data fingerprints; changed source data is drift, not regression.

#### SQL diagnostics

Separate untimed calls with the same SQL and parameters capture actual plans, rows read, scans, logical and LOB reads, spills and `STATISTICS TIME`; the diagnostic copy changes only `NOCOUNT`. Record per-execution compile messages from repeated identical batches; an absent message is not zero, and a plan's `CompileTime` is not recurring cost. Do not add or remove `RECOMPILE` on one small-catalog timing. Configured-identity plans do not prove reader plans; missing reader SHOWPLAN stays NOT RUN.

Larger-scale fixtures (20,000–100,000 executions, child pairing, aggregates and history) used connection-local temporary sources and the harnesses under `.local/backend-validation/tools/`; the C8.2c resource and concurrency replay used fake-driver waves and native WSGI and loopback HTTP against the local SSISDB; their full protocols are at `718fb00:docs/API_ACCEPTANCE.md`.

#### Plan age of a slow Parameters page

The Parameters page sometimes takes over 400 ms on the real machine (the user, 22 December). Locally the same data took 17–29 ms with cached plans and about 620–670 ms when SQL Server had to compile them again, so a new compilation is the suspect; the real machine has not been checked. The query to run right after a slow page, and how to read it, are in `.local/reports/office-queries/`.

### Stream latency run

`tools/stream_latency.py` measures ordinary API latency with and without open change streams (budget 18). Everything runs on the machine that serves the dashboard, because the stream admits only loopback peers:

```
python -B tools/stream_latency.py --config path/to/dashboard.cfg [--days N]
```

- It starts its own development server on a free loopback port (5580 by default) with `runserver.py`'s application, stream handler and detector, pinning 5 s polls, four streams, a 15 s heartbeat and a 3,600 s lifetime.
- Reads: the execution page (`limit=50`) and its summary over the last 30 days, or the configured maximum range if shorter (`--days N` sets N days up to `API_MAX_RANGE_HOURS`; a longer value stops the run as invalid), and History (`limit=50`) for the most frequent package with rows among the window's newest 200 executions.
- Design: 12 order-balanced quartets (none, four, four, none streams) of 50 serial rounds; a separate process holds the streams.
- Validity: every read answered by this server and paired with its `request_completed` record (1,200 per read and condition); streams open with `resync` and close only after the block's last read, judged by the server's log order; exactly none or four client connections before each block (Windows `netstat`); a 120 s watchdog per read. Ctrl+C stops at the next check and still writes both reports.
- Decision: met when each read's p95 with streams is at most 1.10 × without and the execution page's p95 stays under 1 s in both conditions on full 50-row pages; otherwise not met, page target not exercised, invalid, or not a decision run.
- Output: a new folder (default `.local/tmp/stream-latency-<UTC>/`) with `report.md`, `report.json`, `run.json` and `server.log`, naming no folder, project, package or configuration. It takes about 20–45 minutes and reads the catalog only.

## Recorded results

Each record keeps its date, candidate, key figures, limits and evidence path. Timings are local observations, not targets, unless a record says otherwise.

### Real environment: Chrome on 0.8.5, 31 December 2026

Chrome on the VDI showed 0.8.5 alpha on the loopback server. The Tree toolbar offered Recorded, Timeline and Package file in that order. Executables and Events both placed Search inside the field and the page controls at the right.

- **Timeline, success.** The 175-row execution showed the entry package at 21 min 26 s, matching Recorded. Fit step showed a 79 ms task with matching start and end times. Moving the whole-execution strip near the end put left arrows on earlier rows. Selecting a 47 ms row brought its bar back into view. Fit all restored the full span.
- **Loop.** The inner loop took 19 min 04 s. Selecting its penultimate segment showed iteration 19 of 20 with three steps of 63 ms, 47 ms and one minute. The next arrow showed only the 63 ms step at 20 and replaced the previous wait details with the loop details. Selecting that step and returning to Timeline via Recorded kept its selection. Show messages opened five events for iteration 20.
- **Timeline, failure.** On the 325-row execution, Collapse all left the entry package and its immediate steps visible. Fit step on the 3.5 s failed call showed the preceding call and a dashed span for the error branch. Show errors opened the correct path with eight errors, matching the earlier SQL count.
- **Visibility issue, reproduced twice.** In expanded Timeline with the packages collapsed, select the failed call near the bottom and press Escape, once after Fit step and once directly from the row. The inline view kept the selection, details and time range but showed the first rows again. Scrolling the page to the bottom still left the selected row below the visible part of the timeline. The shared frame brings a focused element into view on exit. The timeline also needs to account for the selected row when focus is on a toolbar control. **Retest passed at 16:30 UTC on 31 December.** Chrome on the VDI still showed 0.8.5 alpha. On the same 325-row execution, both Escape paths brought the selected 3.5 s row and its bar into view at the bottom of the inline timeline without manual scrolling. The details and zoom remained in place. The focus outline stayed on Fit step in the first check and on the row in the second.

#### Tree follow-up, 31 December 2026

Chrome on the VDI showed 0.8.5 alpha. The checks used the same ended executions and the supplied local package files.

- **Recorded.** On the 325-row failure, the error branch closed independently. Right entered a called package. Left closed it, then returned to the caller. Dragging the canvas exposed deeper calls. Escape kept the selected deep package header visible. On the 175-row success, keyboard navigation reached the nested loop. The dial opened at 20 with one step. At 19 it showed three. Selecting the wait and moving to 18 updated the path and times. Refresh kept the selection. Show messages gave five events scoped to iteration 18.
- **Timeline.** End reached the last task. Selecting a loop segment and advancing to 18 gave the same wait, statistics ID and times as Recorded. Fit step, two zoom steps in and out, and moving the whole-execution strip worked. Selecting the off-screen wait brought its bar back. Restore view and Refresh retained the row and zoom.
- **Package file.** The 21-step entry package showed the same 16 min 14 s failure as Recorded. The unrecorded branch had no times or message action. Escape kept the 3.5 s failure visible. Show errors gave eight errors and returning kept the file and selection. The six-step file offered eight calls, with four unmatched rows on the first and six on the second. End reached the last. Collapse all, Expand all and a round trip through Timeline kept the call. On the successful execution the file matched the wait at 18 down to the millisecond. Restore view kept it visible. At 20 the design retained the wait with Not recorded and no old times. Reload cleared the file. A 1,749 KB file absent from that execution showed only the 25 design steps, with independent container controls and the expression condition in the details.
- **Visibility on switching views.** With the wait selected at iteration 18 in both Recorded and Timeline, switching in either direction kept the details but showed the top of the diagram. The selected row was outside the visible area. Expanding Recorded and pressing Escape brought it back. The hidden view clears its diagram and draws it again on return. This is separate from the fixed exit behaviour. With focus on the dial, Escape brought the dial into view while the selected wait remained below it. **Retest on 31 December, 19:23 to 19:26 UTC.** Chrome on the VDI showed 0.8.5 alpha. With both views set to the same wait at iteration 18, switching either way brought the selected row into the diagram viewport. Timeline retained the Fit step range. From the six-step package file, Show messages opened five events and returning to Tree restored the selected design step. In all three cases the outer page returned to the top. Scrolling the page down once showed the step at the bottom of the diagram without scrolling inside it. In expanded Recorded, moving from iteration 19 to 18 with the wait selected and pressing Escape kept both the focused dial and the wait visible immediately.

#### Tree page position, 31 December 2026 to 1 January 2027

Chrome on the VDI showed 0.8.5 alpha. The served commit was unknown. On the 325-row failure, switching between Recorded and Timeline with a step selected in each kept the page at the bottom. Each view showed its own selection. Show errors opened the eight errors for the 3.5 s Reporting step. Returning to Tree showed the selected bar at the same zoom. In Package file, the closed Call selector showed 1 of 8, then 3 of 8 after two Down keys. The third call remained selected after a trip to Timeline.

On the 175-row success, the path to RetryWait in iteration 18 wrapped across two lines. From the bottom of Timeline, Show messages opened five events. Returning to Tree showed the selected minute-long bar and its Fit step range without scrolling. With Reporting selected in Recorded, switching back to Timeline also showed the bar.

**Remaining case.** From the bottom of Timeline with that same wait selected, switch to Recorded with no selection, then back. The shorter page fits in the window, so the outer scroll offset falls to zero. Timeline keeps the wait and zoom, but the selected row is below the window. One page scroll reveals it. Leaving for Events from this position and returning also restores that position. The started-only call and failed read cases were not exercised on the VDI.

### Real environment: Chrome on 0.8.4, 30 December 2026

The VDI loopback server showed 0.8.4 alpha and Live. The header had the centred Execution ID field with Open inside it. The checkout there showed changes after the release tag. The exact serving revision was not established.

- **Execution ID.** Enter opened a failed execution at Events / Errors with eight errors. Open rejected zero with a whole-number prompt and kept the current detail. From that page Open reached a successful execution at Executables. Both summaries showed a populated Caller. The SQL comparison in the real environment remains open.
- **Step filters.** Failure showed four rows. Adding a partial name with Enter narrowed the list to one. Its Errors link opened the matching path with eight errors. Returning to Executables preserved both filters. Reset restored the first 50 rows. On the successful execution, a search from page two returned 14 matches on page one.
- **Messages.** On the failed execution, Messages in Executables and Show messages in the expanded 325-row Recorded tree opened the same successful step with five events. Refresh kept the scope. All steps restored the first 50 of 3,307 events. On the successful execution, the entry package showed child events and retained the package scope on page two, with 50 rows per page.

### Real environment: browser checks, 29 and 30 December 2026

Chrome on the VDI used the existing loopback server at `/app/` with 0.8.3 alpha and Live. The Overview and live update assets matched the local build names `overview-tao1SrcB.js` and `live-updates-B5IiL0K9.js`. The browser did not establish the backend revision or SQL identity. The range from 1 January through 29 December and its extension through 30 December both showed 136 executions, 114 succeeded, 22 failed and none running. The latest was in June.

**VIS-01 retry after a real tab switch — PASS at the resolution of Chrome Network.** On page two (50 rows, Created descending, fixed dates), Chrome Offline affected only the inspected tab. Refresh failed in 12.85 ms. Retrying appeared with the previous rows and totals intact. Times below start at that first list request.

| Elapsed | Network observation |
| --- | --- |
| 12.02 s | After about six seconds in another tab, the stream tried to reconnect. No early list request. |
| 30.03 s | One automatic list retry failed in 8.45 ms. |
| About 64 s | After restoring No throttling and switching away and back again, the stream returned HTTP 200 with a subscribe `resync`. No list request on return. |
| About 90 s | One successful list (127 ms, 26.9 kB) and summary (15 ms, 1.0 kB), both HTTP 200. Page two was Live with 50 rows and unchanged totals. |

Both returns preserved the expected schedule of 30 s then 60 s without a manual retry. Chrome showed 1.1 and 1.5 minutes for the last two starts, rounded to tenths of a minute. The waterfall placed the last read near 90,000 ms. Only the first retry was timed to hundredths of a second.

**VIS-01 second window joining during its first read — PASS for both observed cases.** With two visible windows in one profile, start Performance recording in detached DevTools for the second window, minimize DevTools, reload that window and stop recording after Live. Compare the Event log's list request with the shared state callback (`Y` at `live-updates-B5IiL0K9.js:1:47547`, calling `G`, `V` and `z` in this build). Each row uses its own trace clock. The callback time measures browser handling of the join. The second window opened no `changes` connection in either run.

| Page one | List start, ms | Join, ms | Initial list duration in Performance, ms | List / summary pairs in Network, ms |
| --- | ---: | ---: | ---: | --- |
| Last 7 days, empty, 29 Dec | 7,787.8 | 7,804.9 | 21.49 | 15 / 22, then 11 / 11 |
| 1 Jan through 30 Dec, 50 rows, 30 Dec | 9,868.2 | 9,872.4 | 160.30 | 157 / 15 |

All the listed pairs returned HTTP 200. Performance includes the wait on the main thread. For the relative preset, the join preceded list processing at 7,809.4 ms. The browser fixed the end of that range before the server read, so page one could not compare its position and correctly read once more. With fixed bounds the join came 4.2 ms after the request started and the single cycle sufficed. Both windows showed Live. No later detector position was forced.

**Tree — PASS for the sampled iterations.** In a successful 175-row execution, the 19 min 04 s child had one outer iteration and 20 inner ones. Recorded opened at 20. Selecting a wait at 3 and moving to 19 updated its path and times. The three steps took 63 ms, 47 ms and one minute. At 20 only the 63 ms step had a record. Recorded selected the loop and cleared the wait details. The matching six-step package file showed the same timings at 19. At 20 it retained the selected design step, cleared its start and end times and showed two steps as Not recorded. This does not test a disabled step. Replacing the file showed the 18-step entry package (21 min 26 s). Two narrow labels wrapped their last letter onto a separate line. The details showed the full names. Overrides was empty.

**Show errors — PASS for the sampled failed step.** On the 325-row execution the 3.5 s failed task matched the [administrator sample](#real-environment-sql-and-loop-dial-29-december-2026). Show errors kept the correct path and eight errors through Refresh. All steps also showed eight and the earliest error appeared in ascending order across the execution. Chrome reported HTTP 200 and 5.7 kB for each read, 92 ms for the scoped refresh and 275 ms for All steps. These are individual browser observations. A failure within an iteration remains untested.

After reconnecting to the VDI, the original window reported an expired or invalid page link and showed page one with the fixed dates intact. Next cleared the notice and returned 50 rows on page two. The cause of invalidation was not established. The temporary window and DevTools were closed and the Live 24-hour Overview restored. No package was run or saved.

### Real environment: SQL and loop dial, 29 December 2026

The user ran the combined Python probe on the VDI. The application connection reported SQL Server 2016 build `13.0.6500.1`, SSISDB compatibility level 130 and sysadmin membership. These are administrator results. The console returned all three sections without errors.

**Events and Tree.** All 474 visible `OnError` rows had message type 120. The failed step checked on 28 December and its descendants had eight errors both with and without the type filter, matching **Show errors**. The catalog contained 135 executions with executable statistics, at most 363 rows each. Fourteen had a path containing `[3]`. None matched the step-level `.EventHandlers[...]` pattern or had a failed row under an indexed iteration. The 136 Overview executions came from a separate query that did not require statistics.

**Parameters — PASS.** Both ascending orders (name and SQL type) returned the exact ordered SQL sequence of 82 parameter IDs, scope codes and types across two pages. The filter selected Project and System with Boolean, Int32 and String. All requests returned 200. The in-process calls took 214.940 and 22.068 ms by name, 53.271 and 22.049 ms by type. Values were excluded from the comparison.

**Pattern History.** Each request returned 50 rows and HTTP 200. The second page reused the cursor from the second first-page read. WSGI times exclude browser transport. SQL timings are sums of emitted elapsed times from two separate diagnostic replays of each statement after all four reads. The first page also had a fence query, the continuation had none.

| Page | Bytes | WSGI ms, first / repeat | Page statement ODBC execute ms, first / repeat | Event rows read | Logical reads, events / operations / other | SQL compile ms | SQL execution ms |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| First | 32,688 | 193.796 / 146.046 | 124.710 / 122.848 | 20,867 | 63,914 / 260 / 34,121 | 184 / 0 | 135 / 133 |
| Second | 31,683 | 128.424 / 118.517 | 110.386 / 101.818 | 16,788 | 51,422 / 249 / 33,992 | 0 / 0 | 119 / 119 |

Both pages used clustered index seeks on `event_messages` with identical work in each replay pair. The fence had 795 other logical reads, 33 / 0 ms compilation and 5 / 3 ms execution. Compared with [11 December](#real-environment-administrator-sql-sample-11-december-2026), first-page event work was unchanged and other logical reads rose from 20,865 to 34,121. The faster repeated request does not establish a tuning gain or prove the earlier request compiled. The probe measured compilation only on replay.

**Loop dial — PASS for a successful loop.** In Chrome in the real environment a 171-row execution included a 19-minute child with one outer iteration and 20 inner iterations. Recorded opened at 20 with one zero-duration step. The previous button showed three steps and a one-minute span at 19. Dragging the strip reached 3, Right reached 4, dragging the wheel reached 10 and the next button retained the selected step with its path updated to 11. The mouse scroll wheel scrolled the canvas. The same six-step file that had unmatched rows in the earlier execution matched this child. Package file also opened at 20, showed the two absent steps as unrecorded, and showed all three successful at 19. Home reached 1 and dragging the scale returned to 20. The Live Overview and the user's output window were restored.

### Real environment: package files, 29 December 2026

Chrome on the VDI showed 0.8.2 alpha with text buttons for Expand view and Restore view. Five local files from the supplied test project were opened on the failed 325-row execution. Source timestamps postdated the execution. A matching path alone cannot establish that the design was deployed in that form.

| Case | Observed result |
| --- | --- |
| Entry package | PASS for the sampled paths. The 21-step diagram showed a failure after 16 min 14 s, matching the recorded package. The failed package task took 3.5 s. **Show errors** opened the same step with eight errors. Returning to Tree retained the file and selection. An unrecorded successor had no timing or error action. The diagram explicitly excluded event handlers. |
| Successful child | PASS for the sampled overlay. Of 13 design steps, ten showed successful results and three had no record. The child took 1 min 27 s. The final call took 1 min 05 s. Its details listed two alternatives with “any of” and the incoming lines were dashed. Neither predecessor had a record, so the current design does not establish which branch ran. |
| Nested loops | A five-step child reported four unmatched rows. The same script task under iteration 1 had a different outer container name in the recorded path. The file correctly left the result and times empty. A six-step child offered eight calls. Selecting the first and second changed the unmatched count from four to six. End selected the last call. The two recorded iterations did not produce a matching file dial. |
| Design only | PASS. A 1,749 KB file absent from this execution showed 25 steps without the previous selection or results. Collapsing one container left its neighbour open. |
| File handling | Chrome Network recorded six HTTP 200 entries across the test after the initial Tree load. Two were change streams, one queried step errors (123 ms), two read executable pages (70 and 38 ms) and one read children (71 ms). No upload request appeared. Reload returned to Recorded and Package file asked for a new file. |

**Visual Studio 2022 comparison — PASS for the sampled constraints.** The project targeted SQL Server 2022. The designer showed the same relative placement of the 13 steps, the failure branch to the right and two expression constraints on the split. Two dashed arrows reached the final task from above and from the right in both diagrams. The dashboard uses neutral lines and text for the conditions. The six-step file also matched the designer on both loop containers, the four script tasks and the expression between the first two tasks inside the inner loop. This checks the visible structure only. The target version does not identify the SQL Server version hosting the dashboard.

**Long call paths on the text-button build — FAIL.** With eight calls and repeated caller names, the selector used full paths. At about 1,130 pixels of browser content width it occupied about 840 pixels. Open file obscured the mode controls, the status wrapped into a narrow column, and the inline page scrolled horizontally by about 200 pixels. In the expanded panel Restore view was off screen. Escape worked. Switching to a single-call file cleared the overflow.

Visual Studio reported two warnings about protected project information and zero errors. No protected value was needed for this comparison. On exit the user settings file (`.dtproj.user`) had a new modification time. The two package files compared in the designer retained their original modification times. Visual Studio and the developer tools were closed and the Live 24-hour Overview restored. No package was run or saved.

**Long call paths on the icon build — PASS on retest.** At the same approximate browser width, the same six-step file on the 325-row execution showed all eight calls in the menu. The closed selector took about 330 pixels. Both layouts kept the mode buttons, Open file, the summary and the view controls visible without horizontal page scrolling. Several calls still look alike in the closed field. Opening the list distinguishes them and hovering shows the full path.

After selecting the sixth call, End selected the eighth. Expand view retained it. Selecting the second call in the expanded view updated the tooltip. Collapse all and Expand all worked. Restore view and a round trip through Recorded preserved the file and the second call. The browser returned to the Live 24-hour Overview.

### Real environment: browser run, 28 December 2026

The VDI clock showed 28 December, approximately 23:20–23:48 UTC. Chrome Stable `159.0.8154.113` x64 on Windows 11 25H2 build `26200.10248` used the existing loopback development server at `/app/` with the SSISDB of the real environment. The header showed 0.8.2 alpha, Live and Europe/London. The Overview, live updates and tree bundles matched the locally packaged asset names `overview-BqfQ-6t-.js`, `live-updates-CCD2VbHg.js` and `tree-xBvfo2X8.js`. The Expand view button was text only. The backend revision and serving SQL identity were not independently established by the browser.

**Overview and dates — PASS for the observed cases.** The last 24 hours were empty. The inclusive 1 January–28 December selection had 136 executions, 114 succeeded, 22 failed and none running. In January the Total, Running, Succeeded and Failed boxes gave 10, 0, 2 and 8 rows. Running gave an empty table and chart. Changing the filter cleared the old chart while loading. Same-selection refreshes kept the counts, bars and page visible, including during a delayed read. No blanking was visible in the sampled frames. No frame-by-frame recording was made.

The date picker reopened on 21–22 January with Include time off. The two-day chart opened by hour, switched to daily totals of 2 and 5 failures and back to hours. The 22 January chart showed 5 failures in three hours. A month retained the manually selected Hour until reload. Opening the monthly chart afresh selected Day. On 23 January the one failure was below the two successes. No unexpected clipping or overlap was seen in the screens sampled that day. The later package-file check exposed a toolbar overflow. The status selector shortened a long selection with an ellipsis. The browser's native required-field hint briefly covered part of the first suggestion while hovering an empty field. Moving the pointer and typing a prefix left the suggestions readable.

**Browser requests.** Chrome Network times in milliseconds and displayed transfer sizes in kB are individual HTTP 200 observations. They include browser transport and exclude rendering. They establish neither SQL time nor a percentile. The ranges were fixed, status was All, page size was 50 and network emulation was off for this table.

| Read | First page, ms / kB | Second page, ms / kB | Third page, ms / kB | Repeat, ms |
| --- | ---: | ---: | ---: | --- |
| Overview, duration descending | 490 / 26.9 | 265 / 27.2 | — | First 276 and 266 on return, second 105 |
| Overview, warnings descending | 358 / 26.8 | 341 / 27.0 | — | First 208, second 199 |
| Overview, errors descending | 361 / 26.8 | 326 / 27.1 | 207 / 19.2 | First 306, second 212 |
| Standalone exact History, ID descending | 348 / 6.9 | — | — | — |
| Pattern History, ID descending | 431 / 33.1 | 125 / 32.1 | 121 / 9.1 | — |
| Pattern History, ID ascending | 238 / 31.0 | 129 / 33.0 | 108 / 10.3 | First 171 |
| Custom Parameters, name ascending | 34 / 16.1 | 381 / 10.4 | — | — |
| Custom Parameters, type ascending | 270 / 16.0 | 204 / 10.5 | — | — |

Changing the sort returned to page one. The first duration was 21 min 44 s. Different rows at positions 50 and 51 both showed 2 min 08 s. The corresponding warning and error boundaries each stayed at zero with decreasing IDs. Errors gave 50, 50 and 36 rows. These were boundary checks. No exhaustive comparison of all Overview keys was made.

**History — PASS.** The folder, project and package suggestions narrowed to two package names after a prefix. Exact History for the latest execution's package returned 10 rows. The same folder with a literal underscore, the same project and a wildcard package returned 50, 50 and 15 rows in each direction, with the same outer IDs in reverse. Each mixed page warned about comparisons across packages. The chart selected a bar and showed its details. Opening the earliest execution and returning restored the ascending query at page one. Both History views marked failures in the table and with a red strip at the chart baseline, including a 6.6 s failure beside runs longer than 16 minutes.

**Tree and detail.** A failed 325-row execution showed connected packages with multiple tasks and nested calls. Its tree read two batches in 63 and 35 ms and package starts in 63 ms. Package calls listed 27 rows. A branch named OnError contained eight successful report tasks marked as uncertain package starts. Its selected path had a plain OnError segment, so this does not verify a step-level `.EventHandlers[...]` path. One- and two-iteration loops opened. Opening the first iteration's three tasks left the second iteration closed. A successful task showed the iteration index in its path. No failed iteration or dial was observed.

Successful trees with 171, 331 and 363 rows opened. The 331-row tree collapsed to its root and reopened. The 363-row tree matched the previous test catalog maximum. Its two reads took 69 and 37 ms (98.1 and 77.2 kB). Expand view filled the browser content area and Escape restored the inline tree. No sustained stall was visible. The Package file prompt opened, but no matching file or designer was supplied. The Executables duration sort returned pages in 40 and 462 ms. Package calls sorted by duration in 66 ms. Overrides showed an empty state.

**Events and Parameters.** Show errors on a failed step opened Events with that path and eight errors. Empty Search, a keyword and the same search again produced one Events fetch total (309 ms, 2.1 kB), with two matches. The default Parameters request took 116 ms. Project and System with Boolean, Int32 and String took 65 ms in default order. Name and type orders each gave 50 then 32 rows, with matching visible samples. The longest Parameters fetch was 381 ms. The slow-page plan-age query was not run. The 462 ms continuation above was for Executables.

**Live updates on page two.** Observations used real Chrome tabs, network entries and approximate wall-clock action times. The VDI sometimes resynchronized its resolution after a clipped screenshot. The timed switches used full views. No request IDs, raw messages, cursors or precise frame positions were retained.

- **PASS for the manual return check.** A refresh read the list, summary and timeline in 196, 19 and 42 ms. After about 8 s hidden the tab reconnected. Manual Refresh about 15 s after the first click produced one cycle (197, 14 and 48 ms). There was no additional cycle by 32 s from the first click.
- **PASS for the slow return observed.** With Chrome 3G the reads took 2.62, 2.05 and 3.23 s. The page returned about 32 s after completion, beyond 30 s but before five times the read duration. Chrome showed one reconnected stream and no extra data cycle.
- **Partial for backoff.** With Chrome Offline the previous rows, counts and timeline stayed visible with Retrying and a notice. A real switch away and back took about 3 s. Three failed list requests were visible across the offline interval. After network restoration a single successful cycle (196, 13 and 43 ms) restored Live on page two without a manual retry. The timing display could not establish the exact retry deadline.
- **Partial for a window joining at startup.** Both windows reached Live. The second window's initial list and summary took 125 and 15 ms. Repeated slow starts showed list and summary pairs around 2.6 and 2.0 s. No second `changes` connection appeared among its 62 network entries. The snapshots showed Connecting during loading and Live on completion. They did not establish the exact instant of the join.

Both network profiles were restored to No throttling. Temporary windows and DevTools were closed. The original tab returned to the Live 24-hour Overview with 50 rows per page and the timeline closed. The user's server remained running. No package was started. The observations above are transcribed from the VDI and DevTools. No raw screenshots of the real environment were exported.

### Real environment: browser run, 10 December 2026

The user opened the packaged Flask dashboard v0.6.8 at `/app/` over VDI loopback, with the native SSISDB of the real environment. Windows 11 25H2 build `26200.9974`, managed Edge `158.0.4370.33` x64 and Chrome `158.0.8127.108` x64 (incognito). Edge reported that the organisation manages it. The VDI workspace's `dev-next` HEAD was `53280de`. The served `overview-DxtS20dj.js`, `history-gWG0Qlx1.js` and `styles-DiOldOiO.css` asset names match the local packaged build. The server header reported Werkzeug 3.1.9 and Python 3.14.10. The exact running backend revision remains unverified. Both the dashboard and the legacy link loaded. Metadata reported `events`, `values`, `override_values`, `active_estimates` and `change_stream` enabled. The Jan–Dec explicit range held 136 executions, with none running in the observed summary. Network observations come from real browser visibility events, Resource Timing and DevTools, with Disable cache unchecked for the Back check.

| Case | Result in the real environment |
| --- | --- |
| VIS-01, Chrome, Live, Overview page two | The early return after 7.852 s hidden reconnected without another list or summary request. The overdue return after 54.518 s hidden started one list request 3 ms after becoming visible, then one summary request. Both were HTTP 200 and page two stayed selected. No list or summary request started while hidden in either trial. The overdue list took 119 ms and transferred 26,788 B, and the summary took 20 ms and transferred 884 B as reported by Resource Timing. These durations include the browser/loopback path. |
| VIS-01, second visible Chrome window | Both windows showed Live. The second was in the same incognito session and made one list and one summary request (177 and 16 ms in DevTools) with zero `changes` requests. The first window's HTTP 200 EventSource remained open and had an opening `resync` frame. |
| VIS-02, managed Edge, delayed list and summary | DevTools applied the 3G profile to one endpoint at a time. Page two remained in Live with the same selection and one successful list/summary cycle in each of four trials. The delayed list took 2,548 and 2,532 ms for a return before completion (325 ms hidden) and after completion (10.044 s hidden), respectively. The corresponding delayed summaries took 2,023 and 2,034 ms (315 ms and 7.511 s hidden). Two rapid Refresh actions during the first trial did not add a cycle. |
| VIS-02, managed Edge, delayed summary retry | Blocking only summary left page two and its previous counts visible with Retrying and “Summary unavailable. Previous counts shown.” The manual retry started with only summary (HTTP 200, 2,022 ms). After a 315 ms tab switch during the retry, the reopened stream brought one subsequent full list/summary cycle (116 and 2,047 ms, both HTTP 200). The earlier failed full read left no comparable position, so the stream's opening resync caused the follow-up. Page two and its counts recovered. |
| VIS-03, Chrome, Overview pause | After 194.648 s hidden there was no automatic list or summary request. Manual Refresh made one HTTP 200 list and one HTTP 200 summary request (119 and 14 ms) and kept Paused and page two. The explicit Resume control returned the page to Live. |
| CACHE-01, Chrome | Ordinary Back from a detail tab made one new Overview document request (HTTP 200) and restored the selection at page one with Paused. Navigation Timing reported `back_forward`, with `response-cache-control-no-store` and `response-cache-control-no-store-with-js-network-request` among the reasons. The retained-document branch remains NOT RUN. |
| Managed Edge, Overview and layout | The icon, title and version fit the header at normal and narrow widths. Live was green beside Refresh and Pause. Wide cards occupied one row and narrow cards used two columns. At normal zoom, 125% and the narrow layout reached with page zoom, controls remained reachable. In dark and light, the dropdown overlaid content and aligned with the Menu button's right edge. Escape closed it and restored focus to Menu, an outside click dismissed it, and Tab from the theme select closed it and focused the first scope control. |
| Managed Edge, selection and detail | The native calendar applied a date-only range including both dates. Folder and project links, exact Package via Enter, Failed, and Rows 25 combined with the selected error sort. The list showed 8 filtered rows while the cards still counted all 10. The managed browser loaded all six detail tabs, with arrow-key focus across the tab strip. A failed execution opened Events/Errors (8 rows, 2 after a literal search), Executables showed 50 rows, Package calls 27, Parameters 50 and Overrides an empty state. History showed the current row and a 10-run chart. Back restored the applied Overview filters and Live. Forward and a direct execution URL with `#history` opened the History tab. |
| Managed Edge, ended details | The direct History fragment loaded the base and active section once. At 142 s there were no more API reads after startup. The page showed Ended with only manual Refresh available. Manual Refresh added one base read and one History read. |
| Managed Edge, standalone History | Exact names returned 10 runs. LIKE returned 50 on page one and 16 on page two, with six packages on each page and row-level package and estimate text. The chart followed the page. Resource Timing reported HTTP 200 on all three History reads, at 111, 379 and 78 ms with 6,831, 33,140 and 10,119 B transferred, respectively. These are individual browser/loopback samples. |
| Managed Edge, controlled transient failure and fallback | DevTools Offline on the History tab made a manual refresh fail. The existing 16-row LIKE page two and chart stayed visible with a Retrying label and error notice. Restoring No throttling and using Retry recovered the same scope and page in Live. Separately, blocking only `/api/v1/changes` and actually switching tabs closed and failed the stream on return. History kept its rows and displayed amber Polling with Refresh and Pause available. Scheduled History requests returned 200, and Chart kept keyboard focus across a poll. A later automatic probe returned to green Live after the block was removed. The live status had `role="status"`. |
| Sort screens | Default ID and descending Duration, Warnings and Errors loaded first and continuation pages at 50 rows over the 136-execution range. Both count sorts loaded for the 10-execution historical window, where there was no continuation. The [connection check](#real-environment-follow-up-11-december-2026) classified this scope as administrator. |

The managed Edge delay trials used the packaged app in the real environment with real catalog reads. The endpoint-specific rules were cleared and global throttling was returned to No throttling. The [follow-up](#real-environment-follow-up-11-december-2026) exercised a selection change during a delayed read. Newer natural `resync` positions, a frame before an overdue cycle and switching during initial startup remain open. No running execution was visible.

### Real environment: follow-up, 11 December 2026

- **Serving runtime.** Process Explorer identified the Python process that listens on VDI loopback and connects to SQL Server. It runs the VDI's own Python 3.14 x64 installation with `runserver.py` and loads the native `pyodbc` extension from that installation. The user's read-only check with the same interpreter and dashboard connection reported CPython 3.14.10, pip 26.3, pyodbc 5.5.0 and `msodbcsql17.dll` (`SQL_DRIVER_VER` `17.10.0006`). The installed DLL's product version was `17.10.6.1`.
- **SQL visibility and statistics.** The configured connection reported SQL Server `13.0.6500.1`, SSISDB compatibility level 130, effective `sysadmin` and `db_owner` membership and SHOWPLAN. It reported neither `ssis_admin` nor `ssis_logreader` membership. Automatic statistics updates were on and asynchronous updates were off. Each of `internal.event_messages` and `internal.operation_messages` had seven visible statistics, all with `no_recompute = 0`. The [administrator SQL sample](#real-environment-administrator-sql-sample-11-december-2026) used this connection.
- **Ended detail.** On returning to the managed Edge tab at 652 s document age, Resource Timing still showed only startup's four HTTP 200 reads (metadata, server, base execution and History). Edge's standard reload kept the `#history` fragment, selected History and showed Ended. Navigation Timing reported `reload`, and there were exactly the same four successful startup reads.
- **Native cursor expiry.** The real service issued a fresh Overview cursor at 17:04 UTC. Page two held the cursor in Paused until after the reported 1,800 s lifetime. One manual Refresh received HTTP 400 with `cursor_expired`, then made one successful first-page list request (154 ms) and one summary request (15 ms). Edge showed the expiry notice and page one with the same range, status, order, page size and Paused state. There were no additional application reads in the capture.
- **VIS-02 selection change.** With the managed Edge test tab on 3G, keyboard selection changed Duration descending to ID descending and then ID ascending while the descending read was in flight. After a real tab switch and return, the final page was ID ascending, with 50 rows and Live. The obsolete descending request ended after 1.35 s without a completed response. Ascending took 2.55 s and its summary took 2.02 s, both HTTP 200. The new selection stayed visible and No throttling was restored.

The user started a separate loopback preview from checkout `53280de507af` with `LIVE_UPDATES_ENABLED=False`, using the same configured catalog and a temporary WSGI mount. In the managed Edge profile:

| Case | Preview result in the real environment |
| --- | --- |
| Prefix startup and links | Under `/office-check`, the packaged Overview loaded 136 total executions and page two loaded 50 rows. A generated execution link stayed under the prefix, and the selected History fragment survived a browser reload with 11 runs. The Legacy detail link opened the same execution under the prefix. Standalone exact History showed 11 rows and its chart. The selected scope remained in the URL and on reload. |
| VIS-01 with live updates disabled | Overview showed green Polling and made zero stream requests. After a 5.214 s hidden interval, the in-flight manual cycle had completed and returning started no cycle. After a 76.090 s hidden interval, returning started exactly one list request 2 ms after becoming visible, then one summary. Both returned HTTP 200 and page two remained selected. The next scheduled cycle started 30.020 s after the summary finished. |
| VIS-03 with a controlled denial | A second mount returned HTTP 403 only for Overview continuation requests. After Next page, the visible rows and summary counts cleared and the page showed “Access is denied” and Retry. A real switch away and back produced no new API read. At 149 s after the 403, it was still the last API response. Explicit Retry restored the original range, page one, all four totals and green Polling. The mock was confined to the isolated preview. |

The confirmation message in PowerShell and a loopback connection refusal verified the preview's automatic shutdown. The original service continued answering.

### Real environment: administrator SQL sample, 11 December 2026

The user ran a read-only probe in a fresh Python process on the VDI with the configured administrator connection. Overview used the same explicit 1 January to 11 December UTC range and a page size of 50. The probe took a normal cursor from the first response. Exact History used the first Overview row's package, and pattern History used a wildcard package within the same folder and project. All four requests returned HTTP 200. Each request has one Flask test-client sample through response completion. The timings exclude browser and HTTP transport.

Durations are in ms. Setup sums the measured converter registration and cursor creation calls. The residual is the WSGI time left after the measured ODBC phases, including other driver setup, application work and instrumentation. The first fence spent 118.026 ms acquiring the first connection in the probe process.

| Request | Rows | Body bytes | WSGI | Connect | Setup | Execute | Fetch | Cursor close | Connection close | Residual |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overview first page | 50 | 26,681 | 279.119 | 118.989 | 0.051 | 132.457 | 2.458 | 2.472 | 4.740 | 17.952 |
| Overview continuation | 50 | 26,488 | 100.331 | 1.083 | 0.021 | 86.398 | 3.121 | 1.062 | 2.863 | 5.783 |
| Exact History | 10 | 6,531 | 104.811 | 2.393 | 0.054 | 61.347 | 0.614 | 1.698 | 5.260 | 33.445 |
| Pattern History | 50 | 32,688 | 401.234 | 2.468 | 0.048 | 343.868 | 2.895 | 1.899 | 7.277 | 42.779 |

The two SQL diagnostic replays used the same bound parameters, `NOCOUNT OFF` to retain statement messages, and session-level `STATISTICS IO`, `TIME` and `XML`. Both ran against the existing shared SQL cache. Rows read and logical reads were identical across the two replays of each statement. Each recorded `event_messages` access was a clustered index seek. The time columns sum the emitted SQL Server elapsed messages in the first and second replays, in ms. A dash marks an unreported entry.

| Statement | Event rows read | Event logical reads | Operation-message logical reads | Other logical reads | Compile elapsed | Execution elapsed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Overview continuation page | 16,788 | 51,422 | 249 | 32,019 | 97 / 0 | 113 / 99 |
| Exact History fence | — | — | — | 34 | 30 / 0 | 4 / 3 |
| Exact History page | 11,730 | 35,932 | 72 | 5,168 | 209 / 0 | 89 / 75 |
| Pattern History fence | — | — | — | 723 | 31 / 0 | 3 / 3 |
| Pattern History page | 20,867 | 63,914 | 260 | 20,865 | 170 / 0 | 162 / 166 |

The pattern page statement accounted for 310.338 ms of the 343.868 ms spent in ODBC execution for that request. The replays executed it in 162 and 166 ms, and the first replay also compiled it for 170 ms. The request's 310 ms is close to compile plus execution, so it probably included a compile that a warm request would skip. The probe did not record compilation for the request itself, so take one more warm sample before tuning. It returned 50 rows in the wildcard scope, while the exact case returned 10 rows for one package. These observations cover the configured administrator and one catalog sample. Real Windows readers, a History continuation with SQL diagnostics and representative sampling remain open. The sanitized receipt is in `.local/reports/backend/20261211-office-admin/probe.json`.

### Earlier results

One line per record, newest first. The full Progress notes of 22–26 December are at `0f167d1:docs/PROGRESS.md` and the browser records of 24 and 26 December at `0f167d1:docs/ACCEPTANCE.md`. The records of 13–21 December at `bdb5b6a:docs/PROGRESS.md`, those through 10 December at `6197a34:docs/ACCEPTANCE.md`; earlier ones are at `718fb00:docs/API_ACCEPTANCE.md`, and those up to 15 November with all intermediate tables at `6180174`. Open checks from these records are on the [next run in the real environment](#next-run-in-the-real-environment) and under the [gates](PROGRESS.md#acceptance-gates).

| Date | Record | Outcome |
| --- | --- | --- |
| 2 Jan | Overview page by ID, SQL (`fix/overview-list-into`, against `7255f26`; the same restored copy of the local SSISDB at 500 to 100,000 executions; sampled statistics, warm cache; milliseconds, medians of 5 rounds to 20,000 and 3 above, of 2 for old statistics and few rights, before / now) | The form found for [History](#earlier-results) in the next line. **Administrator,** page of 50 newest first, 7 days, at 1,000, 2,000, 5,000, 20,000, 50,000 and 100,000: 14 / 15, 23 / 15, 34 / 15, 120 / 16, 163 / 24, 360 / 26; one package at 100,000 245 / 21, 200 rows 367 / 27. Oldest first keeps its text (360 / 359 at 100,000; the new form took 722 in place of 334 in a run of its own, 5 rounds). **A reader with rights on every single execution,** the same page at 1,000 and 2,000: 188 / 40, 592 / 47, oldest first 174 / 53, 617 / 55; from 5,000 on about as before (34 / 48, 36 / 46, 46 / 51, 49 / 44). **Slower:** the page starts from the newest run and passes what does not match, where it could go to an ID before. A page far down the list, newest first, at 20,000, 50,000 and 100,000: administrator 23 / 45, 44 / 89, 74 / 169, reader 37 / 71, 45 / 115, 49 / 192. The newest page of an old day: administrator 19 / 40, 37 / 90, 31 / 162, reader 38 / 75, 45 / 116, 37 / 153. Far down oldest first: reader 41 / 75, 46 / 117, 37 / 204, administrator as before. At 500 both accounts wait 10 to 50 ms more. The other reads of such a reader (counts, timeline, sorted lists) were no faster in this form at 2,000, 5,000 and 100,000 and keep their text. Also timed at 100,000: statistics 20 days old (administrator 427 / 34, reader 44 / 54) and rights on 2% (127 / 135). Same rows before and now in every case and size; the reader's are also those of the administrator with the queries of `c41f44f` (711 rows in 12 cases). NOT RUN: cold cache, several readers at once, members of `ssis_admin` and `ssis_logreader` on their own, the real environment. Evidence `.local/reports/backend/20270101-overview-reader-sql/results/byid/` |
| 2 Jan | History for readers, SQL (`fbcf97d`, against `adcbac3`; the same restored copy of the local SSISDB at 500 to 100,000 executions, a fifth of them of one package; sampled statistics, warm cache; milliseconds, medians of 2 to 8 rounds, the earlier queries as reader once) | **A reader with rights on every single execution,** before / now. Newest ID of an absent name at 5,000, 20,000 and 100,000: 1,460 / 1, 6,289 / 13, 26,671 / 70. Page of 50 by ID of the frequent package: 3,322 / 98, 11,658 / 202, **over 30 s, the query limit** / 567; sorted by start 1,991 / 231, 7,997 / 373, now 863 at 100,000; a pattern that selects everything 3,259 / 402, 12,559 / 786, now 2,903 at 100,000 and 3,958 sorted by start. **Administrator:** page by ID at 1,000, 5,000, 20,000 and 100,000 57 / 45, 112 / 59, 243 / 140, 756 / 497, everything by pattern 57 / 56, 136 / 97, 446 / 227, 1,615 / 960, newest ID of an absent name 4 / 1, 24 / 2, 127 / 8, 648 / 54; the other orders as before within the spread. Slower: at 500 executions (page 56 / 95), and at 100,000 for a package without recent runs (306 / 375). **How:** the forms of the Overview, and three findings. An `INSERT` from the view needs an eager spool, as the view calls functions; below the `TOP` it reads the whole scope (the page's selection alone, as administrator with a goal of all rows, 1,791 in place of 8 at 100,000), so the view is read with `SELECT ... INTO`. An ID range as a plain condition is applied to the operations too, which are then read again for each execution (as reader 1,677 in place of 63 at 2,000). With a parameter in the sort key the rights are tested before the sort (1,228 in place of 171 at 20,000), so that statement is compiled for its order. Also timed at 100,000: statistics 20 days old (539 by ID, 3,089 everything), rights on 2% (1,067 for a page without a visible row and 3,675), none (527 to find no ID), and a page of 200 that matches everything (12,613). Same rows as the earlier queries as administrator: 1,073 in 28 cases. NOT RUN: cold cache, several readers at once, a catalog with many accounts, the real environment. Evidence `.local/reports/backend/20270101-history-reader-sql/` |
| 1 Jan | Overview for readers, SQL (`da67835`, against `c41f44f`; the same restored copy of the local SSISDB, at 2,000, 5,000, 20,000, 50,000 and 100,000 executions; sampled statistics, warm cache; milliseconds, medians of 2 to 5 rounds, the earlier queries as reader at 20,000 and 100,000 once) | **A reader with rights on every single execution,** 7 days, before / now. At 2,000: newest ID 176 / 3, page of 50 226 / 517, counts 191 / 144. At 5,000: 458 / 3, 515 / 44, 445 / 216. At 20,000: 1,226 / 3, 2,170 / 45, 1,705 / 599. At 100,000: **over 30 s, the query limit** / 3, page of 50 28,565 / 41, of 200 28,525 (9,663 in another run) / 118, counts over 30 s / 2,484, newest ID of an old period 8,049 / 664; timeline 26,480 / 2,628, sorted by package 24,435 / 3,111, by duration 27,295 / 3,002. The page is slower only in the smallest catalog, and a 24-hour period costs 0.13 s more there and in the sorts. By errors over 24 hours at 20,000 with 10 messages each: 9,309 / 1,342 (3 and 5 runs; 1,759 in another set of 3); the choice between lookups and a scan took 7,515 / 117 of it. **Administrator:** the newest ID takes 1 in place of 6 to 151, and all else is as before within the spread, but for the sort by package up to 20,000 (225 / 243 there), the sort by duration at 100,000 (734 / 858) and the newest ID of an old period (55 / 587 at 100,000, 29 / 126 at 20,000), as newer runs are passed by one at a time. **How:** `FORCE ORDER, LOOP JOIN`, planned for 500 rows of all executions; whole cohorts are read into a table first, with `RECOMPILE`. Without the 500 a page took 2.8 s at 5,000; merge joins 4.6 s for a rare package; `NO_PERFORMANCE_SPOOL` over 4 s at 1,000. Also timed at 100,000: statistics 20 days old (44 to 46 for a page, 2,466 for counts), rights on 2% (102 and 1,342), no rights (983 to find no ID). As reader with every right the same 891 rows as the earlier queries as administrator, in 25 cases at 100,000. NOT RUN: cold cache, several readers at once, a catalog with many accounts, many messages per execution, the real environment. Evidence `.local/reports/backend/20270101-overview-reader-sql/` |
| 1 Jan | Packages view, SQL (`a3933c5`; a restored copy of the local SSISDB, emptied and filled with 2,000, 20,000 and 100,000 executions over 30 days; sampled statistics, warm cache, page of 50; medians: reader 5 / 3 / 4 rounds by size, administrator and errors 5, rights on 2% 2) | Milliseconds at 2,000 / 20,000 / 100,000 for a reader with rights on every execution: rows and counts 191 / 360 / 1,003 for 24 hours and 344 / 1,240 / 3,016 for 7 days; latest runs with typical durations 428 / 2,883 / 3,015 and 423 / 2,878 / 3,407; the No run list 418 / 2,873 / 2,879 and 415 / 2,886 / 3,288. With rights on 2% of 100,000: 770 to 1,523. Administrator at 100,000: rows 265 and 525, latest runs 1,125 and 1,256, No run 1,057 and 1,221. First errors of 20 runs: 16 with 10 messages each, 129 with 1,000, 955 with 10,000; the reader 18, 157, 992. Before it was built, today's Overview (summary and list, 7 days) took 637 for the administrator and 20,262 for the reader at 100,000. **Plans for a reader without sight of all:** hints that were right with FULLSCAN statistics copied the whole permission table with sampled ones (rows over 7 days 4.5 to 5.6 s, latest runs 5.7 to 9.1 s). The statements now plan for 500 rows (`TOP (@all)`, `OPTIMIZE FOR`). With sampled statistics 500 held at seven sizes from 2,000 to 100,000, while 100 was too few at 2,000 and 2,000 too many at 50,000 (`goal-sizes.log`, `goal-20000-forms.log`, `goal-period-recompile.log`, `goal-single-runs.log`). With statistics 20 days old, at 100,000, the final forms took 963 and 2,623 for the period and 1,825 and 1,819 for the newest 20,000 IDs (`goal-500-old-statistics.log`); with FULLSCAN statistics only goals of 1,000 and 2,000 were timed. Same rows as a reckoning from the internal tables for both accounts and for rights on 2%. On the local SSISDB itself the three routes matched plain queries of the public views, error texts included. NOT RUN: cold cache, several readers at once, thousands of packages, a catalog with many accounts, the real environment. Evidence `.local/reports/backend/20270101-packages-view-sql/` |
| 29 Dec | Package file view on 474 public packages of format 8 (`4a9ba46`; synthetic preview at 1400 px, light) | Headless Chrome 159. Reading: 2,148 steps and 1,343 constraints agreed with an independent reader; five other files were refused with the right reason. Drawing: 1,013 states with containers open and closed, no overlap, nothing cut off; before the fix the word Disabled covered a name or a line in three files. With a made-up execution on every package (5,238 results, 189 dials on view): results, times, iterations and dials as expected. The 57 packages of the core group also in Edge 152 and at 80% and 150% page zoom. Faults put in on purpose were all reported: 39 for reading, 52 for drawing, 8 for results. NOT RUN: Firefox, Safari, touch, a screen reader, dark theme beyond a few pictures. Evidence `.local/reports/frontend/20261229-package-reader/`, `20261229-package-drawing/` |
| 29 Dec | List of all errors by message type 120 (`perf/error-list-type`; local SQL Server 2022, synthetic events, rolled back) | A granted reader, fence and first page, median before and now: 3,000 events 0.15 and 0.30 s; 10,000 with one error 4.8 and 0.03 s, with 200 errors 5.1 and 0.17 s; 30,000 13.2 and 0.56 s; 100,000 1.4 and 1.8 s, where the old plan was good already. The administrator is unchanged. All 474 `OnError` events of the test catalog in the real environment and all 16 local ones have the type. NOT RUN: the production server, real message sizes, several readers at once. Evidence `.local/reports/backend/20261229-error-list-type/` |
| 26 Dec | An execution on the package file view (`feature/tree-view`, 6c.2; synthetic preview and the local SSISDB, read only) | Headless Chrome 159 on 10 real executions with the files of their packages: DailyETLMain's two successful runs had a result on all 94 steps; Parent's three had one on all four steps, with the dial of its loop of two iterations, the two calls that a stop had cancelled as Cancelled, and the calls of Probe to choose from; the two failed runs of DailyETLMain without any row said "not recorded in this execution". The result, time, start and path of all 206 steps with a row equalled the API's. On synthetic data in Chrome and Firefox 153: loops of 70 and 832 iterations, a loop in a loop, a running execution, 390 px and both themes, page zoom from 80% to 200% in Firefox: no step or dial overlaps another, and turning the dial by one takes under 1 ms. NOT RUN: a real loop of more than two iterations, a granted reader, a screen reader, touch, Safari. Evidence `.local/reports/frontend/20261226-package-results/` |
| 26 Dec | Package file view of the Tree tab (`feature/tree-view`, 6c.1; synthetic preview, real and made-up `.dtsx` files) | Headless Chrome 159, Edge 152 and Firefox 153. WideWorldImporters' DailyETLMain (94 steps), the fixture project's packages and three made with the SSIS runtime: no step overlaps another, leaves its container or cuts its name, as saved, all open and all closed, and all open at page zoom from 80% to 200%; a small one in Chrome and Edge also at widths of 320 to 1366 px. In the round 5 browser checks, DailyETLMain took 15–23 ms to read and draw and 6–9 ms to open in full. The 2,000-step chain took 225–252 ms, and the 2,000-step example with 1,328 named constraints took 1.4–1.6 s to read and draw. In Chrome and Edge, the sample packages and 62 of 66 small test files had clear lines and labels in all three states. Two files with identical contents (behind and overflow) had a line passing behind a step. Two others (dense and warning) had partly covered labels and the toolbar reported them. Of 1,200 random nested packages with most lines named, 116 had a line behind a step and 29 showed the coverage warning. None had covered words without it. Ten unusable files were refused with their reasons, which are read in full at 390 px; opening a file sent no request. Real drags selected no text, also in the recorded tree where all of it fits (273 characters before). Edge logs two blocked inline styles for a file that is not XML: they are in the browser's own error document. NOT RUN: a package written by SQL Server 2014, a screen reader, a real touch screen, Safari. Evidence `.local/reports/frontend/20261226-package-file/` |
| 24 Dec | Local browser checks (`feature/tree-view`, uncommitted; synthetic preview) | Headless Chrome 159, Edge 152 and Firefox 153. Real page zoom found and fixed the dots of the tree diagram in nested frames (now within 0.5 px sideways and 1.3 px in height from 80% to 200%); filter popovers and sortable headers passed by keyboard; 28 controlled hidden-tab cases with positioned `resync` frames passed (VIS-01–02, the Overview and a running detail); the retained-document return worked only with `no-store` removed by a proxy. NOT RUN: a screen reader, a real touch screen, Safari. Evidence `.local/reports/frontend/20261224-browser-checks/` |
| 22–23 Dec | Tree tab (6a, 6b and the dial; synthetic rows and the local SSISDB) | Local fixture medians: 2,000 rows read in 0.36 s for the administrator and 2.8 s for a granted reader; package starts in 1.5 s for the four calls of a local execution and 3.0 s for a granted reader's first page at 2,000 calls (17 December). Chromium on synthetic rows: 2,000 separate package calls (4,001 rows) open in 1.3 s and close one in 0.5 s; with 1,000 called packages (3,001 rows) closing all takes 0.3 s, opening all 0.8 s and Expand view 0.6 s; a loop of 832 iterations opens in 41 ms as a list and 2.3 ms with the dial, and another iteration takes 0.5 ms (median of 200; 3.1 ms beside 1,900 other rows). Text keeps a contrast of at least 4.5:1 in both themes. Five real `Parent.dtsx` runs (900804–900808), one of them stopped: while running or stopping, the finished loop showed its result and both parallel packages End unconfirmed; after the stop both calls read Cancelled, the step in each package Failure, and the packages stayed End unconfirmed. Firefox: the user dragged a package of 363 observations without a problem. NOT RUN: a real loop of more than two iterations, a screen reader, a real touch screen, Safari |
| 21 Dec | Parameters value conversion | HEAD `ea0a2b7`; medians on the local SSISDB (5 rounds; 2 for the reader at 20,000), same rows on every call and equal total response-body bytes per walk on the real catalog. With 2,000 package parameters added to one execution (2,078 in all) a granted reader's first page fell from 718 to 41 ms in scope order and from 1,355 to 670 ms by name, the administrator's from 29 to 18 and from 28 to 16; with 50,000 rows of other executions the reader's fell from 712 to 64 and from 1,408 to 747. At 20,000 the reader's first scope page fell from 6.1 s to 60 ms. The conversion seeks the page's 51 rows instead of scanning the table. The cached conversion plan seen after 30 runs over small, large and empty pages and both identities also seeks; compilation cost, plan generations and actual operator counts were not measured for those mixed runs. At 100 parameters most reader pages were faster and two were 2–8 ms slower, within the spread. NOT RUN: compatibility level 130, name and type pages for the reader at 20,000, a cold buffer cache, the server of the real environment. Evidence `.local/reports/backend/20261221-parameter-conversion/` |
| 21 Dec | Parameters filter (`d2c1d43`) | 2,000 parameters in one execution, local SSISDB: unfiltered pages read as before (median 32.8 against 32.4 ms), type selections 28–45 ms as administrator. A granted reader (`EXECUTE AS USER`) took 518 ms unfiltered (680 before) and 590 ms for System only (554 before), 662–718 ms in a later run, and 1.3 s for a String page whose plan scanned the table. With 50,000 rows of other executions the String page seeks (586 ms) and the unfiltered page took 527 ms (395 before). Reader times depend on the plan chosen for the catalog's size. NOT RUN: a cold buffer cache, the server of the real environment. Evidence `.local/reports/backend/20261221-param-filter/` |
| 16–18 Dec | Detail and History column sorts (`ea08e79`, `64e4074`, `a7bdda8`, `e1d268d`, `8954976`) | Local SSISDB, medians. Parameters, 2,015 rows, granted reader: name pages 1.45 s as before, scope pages 0.76 s, half the earlier time. Overrides, 2,000 rows, reader: ID pages 42–52 ms (567–591 before), path pages 775–807 ms. Executables, 2,000 rows, reader: ID pages 56–70 ms (Started and ID pages 1,358–1,529 before), other orders 568–811 ms; administrator 25–60 ms, names 133–152 ms. Package calls, 2,000 calls: end, duration and recording orders 317–393 ms as administrator and 2.9–3.4 s for the reader, names 370–440 ms as administrator (review round 1, before the last change to the statement) and 6.1–6.3 s for the reader (as adopted) (start and ID pages 407–728 ms and 7.5–14.2 s before). History by exact names, 20,000 executions with 5,000 in scope, before the `KEEPFIXED PLAN` hint: 192–263 ms as administrator (its ID page 231–256 before), 12.0–12.8 s for the reader's first pages by created time and duration (its ID page 12.5 s before); with 10,000 in scope and two package sizes alternating, pages took 231–360 ms with the hint and 268–405 without it. NOT RUN: the reader at 20,000 parameters, overrides, executables and package calls, and for History continuations and ascending pages; the catalog of the real environment. Evidence `.local/reports/backend/20261216-parameter-sorts/`, `.local/reports/backend/20261217-override-sorts/`, `.local/reports/backend/20261217-executable-sorts/`, `.local/reports/backend/20261217-child-sorts/` and `.local/reports/backend/20261218-history-sorts/` |
| 13–14 Dec | Child pairing (R-15, batch L) | HEAD's neighbor lookup between repeated page starts is one `TOP (1)` per start whose plan can scan `internal.event_messages` from one end: with 306,033 operation messages (300,000 added for other executions) about 1.06M event-message reads and 8.4–20.6 s a page across the saved runs. Each gap between two page starts of one key is now searched from both ends in doubling ID ranges that stop at the nearest keyed event; each pass first moves the open ends to the execution's nearest messages by an ID-only seek, then reads its ranges merged across keys, with closed ID bounds and the start/post filters inside; the 64-event windows take their IDs from the operation index and read one row per captured entry. Final run, three samples (administrator; per-grant reader): 300,000 other messages before the execution 1.48 s against 13.6 s (3.8 s against 14.5 s), after it 1.32 s against 19.7 s (3.1 s against 20.6 s), none 0.29 s against 8.5 s (3.3 s against 10.8 s). One sample each, administrator: 300,000 other messages inside one gap 1.14 s against 13.0 s, 220,000 inside the gaps between repeated starts and 20,000 after the last 0.57 s against 12.7 s, 200k events of the execution in one gap whose post lies near its start 2.26 s against 1.93 s, with a second post near its end 1.38 s against 8.57 s, 200k events between two keys' starts 2.32 s against 1.63 s (statement times equal, about 1.7 s, mostly the walk). Reader, one sample: 20k events in one gap 2.15 s against 7.10 s, with the second post 1.80 s against 6.66 s, the 220,000/20,000 case 1.42 s against 15.0 s. Event-message reads stayed between 6.5k and 55k a page; HEAD's from 25k to 2.2M. Statistics refreshed inside a rolled-back fixture stay behind (306,031 rows recorded for a 2,331-row table), so plans and timings differ between runs: an earlier run of the previous form measured 0.44 → 0.24 s without other messages, and the reader's permission plan once cost about 0.5 ms per operation message read (20k in one gap: 23.6 s against 16.4 s), against 0.2 s for the whole candidate selection in the final run. Measured and rejected: one range over all starts (6.5 s administrator, 277 s reader on the 200k block); each gap read whole; IDs looked up one by one (7.5 s against 1.5 s with 200k events in one gap) or in runs; `FORCE ORDER, LOOP JOIN`; `LOOP JOIN` on the range read. Equal rows on up to four pages of eight chains per case (order, direction, page size 50 and 7) and in the native pairing suite; timing and I/O cover the first descending-ID page. Measured, unchanged and still open: the candidate selection reads all other messages that lie before the execution, the forward walk about 300k after it and, with 20k events of the execution, the reader's candidate selection and backward walk took about 10 s and 9 s under the slower permission plan. NOT RUN: reader plans in the real environment; a large real catalog; fine-grained interleaving of concurrent executions (the in-gap fixtures add other executions' messages in blocks). Evidence `.local/reports/backend/20261213-child-pairing/` |
| 10 Dec | Live updates across real tabs, headless Chrome against the local SSISDB (`49959c5`) | An early return (hidden 12 s) made no read; an overdue one (hidden 45 s) made one cycle 8 ms after showing, which reflected the new stream's `resync`. A second visible window joined without a stream and made one list and one summary read. The O10 check accepts the steady reduced-motion highlight as well as the 2 s animation; its native rerun, with live updates off, passed with one local `Probe.dtsx` run (execution 65410). Evidence `.local/reports/frontend/20261210-live-tabs/` |
| 10 Dec | Cohort-wide warning/error sorts (`49959c5`) | Small cohorts sometimes scanned the messages once per cohort row (per-grant reader 21–31 s); a 10% window spent 38–55 s in the reader's permission checks. Key lookups now run while the cohort holds at most a third of the visible executions, counted without the window or the fence; the threshold is provisional, between the measured 25% and 50% points. The reader's 28.2 and 38.1 s cases fell to 0.8 and 1.6 s (0.65 s in a rerun) with equal rows; at 50% it pays 0.3–0.5 s more. NOT RUN also: sparse grants, other densities, concurrent writes. Evidence `.local/reports/backend/20261210-cohort-sorts/` |
| 10 Dec | Plan reuse as messages grow (`1f6932b`; records `cdd5efc`, `af42a98`) | Seven page, History and detail-count cases under both identities, at compatibility level 160 with synchronous automatic statistics update: below a statistics threshold a plan compiled on a small catalog did similar work to a fresh one, though the small-catalog page plans read every message until the switch to per-row seeks; past each threshold it recompiled once (97–806 ms), then matched. No SQL change. NOT RUN also: continuation pages, ascending orders, a reader-triggered update, asynchronous or disabled updates, concurrent writes |
| 8–9 Dec | Resync reads (`a64b694`) | A `resync` the last read reflects costs no read: the first load made one list and one summary read instead of two of each (an estimated 0.6–0.7 s avoided locally). A local `Probe.dtsx` run (21175) racing the stream brought one read per change. The first load in the real environment read each once |
| 6 Dec | Local browser follow-ups (`58ffb60`) | Native Overview, detail and History under `/dashboard`; Chrome and Edge at 1280, 768 and 360 px, Firefox navigation; VIS-01–03, CACHE-01 fresh Back, R-01 with estimates and completion focus, controlled N-01 and reversed timing, emulated reduced motion and forced colors passed. F003 failed here and passed after `f54062b`. Limits: in `Asia/Tokyo` the list rejects a start that projects to local year 10000, and a date-only end of 31 December 9999 is refused. Evidence `.local/reports/frontend/20261206-browser-acceptance/` |
| 5 Dec | Detail event counts (`7bc957e`) | Their cost does not follow the catalog, but a per-grant reader paid the view's permission check per message (28.5 s for 100,000). With `OPTION (FORCE ORDER, LOOP JOIN)` the check still runs per message, but a spool holds `sysowners` to 7 reads per non-empty target: 3.6 s, with equal counts. NOT RUN also: many permission rows, concurrent or interleaved logging, Scale Out messages |
| 4 Dec | Event-count SQL study (`6488aa5`) | The page's warning/error count merge-joined each page row's messages with a scan of `event_messages` from its start, so cost followed the whole table. A pre-created count table and `OPTION (FORCE ORDER, LOOP JOIN)` without `RECOMPILE`: execution page p95 in the real environment 1,363.9 → 165.8 ms without streams and 1,354.0 → 167.0 ms with four, exact History 113.4 → 84.3 ms. Evidence `.local/reports/backend/20261204-sql-perf/` |
| 4 Dec | Stream latency in the real environment (`b75f4fc`) | Two runs of 7,200 paired serial reads: p95 ratios with four streams 0.971–1.005. The user counted budget 18 met and moved the 1 s page target to the SQL pass. NOT RUN: frame traffic, concurrent clients |
| 4 Dec | P5.3f budgets 1–2 on the native pages (`5f1fbd0`) | Polls 5.004–5.420 s apart, database median 8.3 ms. Change to frame p95 5.18 s from the start of the first poll that could see the change (6.83 s from catalog stamps, where running executions are stamped while queued); change to completed refresh p95 5.67 s (Overview) and 5.66 s (History). NOT RUN: a busy catalog, reader identities |
| 3 Dec | P5.3f capacity and API latency (`5f1fbd0`, reported in `c004634`) | Budget 17 in Chromium over HTTP/1.1: one Overview tab's reads waited at most 4.4 ms with the stream, six 933 ms and seven 1,222 ms (loads). Budget 18's development-server ratios were unstable; the run in the real environment settled it |
| 3 Dec | P5.3f recovery and transport (`5f1fbd0`) | Against a fake catalog: cuts, generation changes, log overflow, `stale` and detector restarts recovered as designed; 20 changes gave 20 frames and 20 reads per page; heartbeats 15.00–15.02 s, lifetime 300 s; initial loads 41,156 / 45,031 / 36,995 B |
| 3 Dec | P5.3d client stream (`57fbaa0`) | Budgets 8, 15 and 16 met with scripted visibility: fallback 10.0 s; one GET per probe and one HEAD after a timed-out or closed probe, probes observed to 61 s; handover 1–9 ms. Closed streams kept their slots until the next heartbeat (fixed) |
| 3 Dec | P5.3c detector SQL cost (`0044fa6`) | Idle polls read no execution rows, all under 100 ms. At 100,000 executions the worst poll read 2,059 pages and the worst seed 1,504, over the first caps; the user raised them to 2,200 and 1,600 on 7 December. The slowest seed took 211 ms against the 200 ms target in the first run and 69 ms in the rerun. A 30-minute soak: 359 polls, p95 20.8 ms. NOT RUN: a busy or 100,000-execution real catalog, longer or reseeding soaks |
| 3 Dec | P5.3c stream budgets (`7161098`) | Budgets 5, 6 (without a proxy), 7, 9, 10, 12 (with the output cap raised so writes block) and 13 met on loopback. Proxy idle timeouts wait for hosting |
| 2 Dec | P5.3a stream probes (`3c04414`) | Chromium reopens about 1 s after a normal end with its last event ID. Werkzeug has no send timeout, so the shipped handler bounds each write and resets ended streams |
| 22 Nov | P5.2 stream prototype (`5a0a6a3`) | Loopback SSE on threaded Werkzeug; six streams in one browser starved other requests to the origin, which led to one stream per browser |
| 20 Nov | Ordinary-sort logging lookup (`8413d7e`) | Grouped system `LOGGING_LEVEL` lookup; no duplicate execution rows in 20 fixture cases. NOT RUN: actual plans and operator rows read, a naturally occurring duplicate, 100,000 rows, a catalog of the real environment |
| 16–17 Nov | Parameter scope order and filter (`e59b400`, `0c57c40`) | Two-part seek on `object_type, execution_parameter_id`; `scope` filter bound to the cursor; reads unchanged unfiltered. NOT RUN: plans and compile time, a real catalog with scopes interleaved by ID, hundreds of parameters per execution, a catalog of the real environment |
| 15 Nov | Page-selection `RECOMPILE` removal (`6fd1b6f`) | The user's decision; all 30 sorted cases 64–239 ms faster on the small catalog |
| 14 Nov | Calculated-sort logging lookup (`3648ad4`) | Deterministic grouped lookup; 51 ordered-ID comparisons equal |
| 14 Nov | Reversed-duration sort key (`34bfe8e`) | End-before-start rows sort with the NULLs; only the intended pages changed |
| 14 Nov | Batch H `RECOMPILE` narrowing (`a44ef35`) | Four of ten hints removed from the execution list |
| 8 Nov | C1 package filter, C3 detail and C4 list-page estimates (`d4ffa47`, `9090b0c`, `bf7c772`) | Exact package predicate in six cohort batches; estimates read the visible source once (no index covers names or end times); per-process estimate cache |
| 7 Nov | P5.1b change-detection SQL (`ecc5324`) | Poll and seed bounded by operation IDs, measured at 2,000–100,000 executions |
| 26–27 Oct | G01/G02 and the legacy integration review follow-up (`131fece`, `8b51ee2`) | History selects 201 IDs before enrichment (2,592,402 → 2,402 source rows at 2,000); 100,000-row descending first page median 570 ms with tempdb spills; an 11.85 s outlier unexplained (R-05). The server label follows legacy's `@@SERVERNAME`/SQL Azure expression; a renamed host and SQL Azure are NOT RUN |
| 26 Oct | C8.2c local resources (`864ec53`) | Four-client fake-driver, WSGI and loopback HTTP replay with zero leaked owners; HTTP disconnect leaves SQL running until its timeout |
| 24 Oct | C8.2b.2b.R1 child pairing and C8.2b.2c aggregates/history (`1699821`) | Pairing work bounded from 2,000 to 50,000 repeated starts; history materializes only successes after the sampling floor; oracle-equal at 2,000–100,000 |
| 18 Oct | C8.2b.2b observations and text | Oracle-equal DTOs; a 200-row maximal-text Events page reaches 43,238,902 bytes |
| 17 Oct | C8.2b.2a cardinality (`9bd7a9c`) and C8.2b.3 remedies (`ce8d04e`) | 20,000 executions: ordinary-sort SQL p95 303–584 ms, calculated sorts 4.7–5.9 s before narrow cohorts, cached ID selection and event join order |
| 16–17 Oct | C8.2b.1 baseline and review replay (`9bd7a9c`) | 2,000 schema-validated responses over all fourteen operations; 1,249 native assertions |


## Legacy and backend checks

The Stage B checklist for the retained legacy pages: 25 of 30 cases passed on 15 October 2026 (Windows x64, CPython 3.14.8, ODBC Driver 17.10, SQL Server 2022, deployed fixtures and both actual Windows readers; evidence `.local/backend-validation/runs/2026-10-15/`).

| Cases | Status |
| --- | --- |
| ENV-01/02, CFG-01/02 (runtime, driver, configuration) | PASS; ENV-01 repeated on CPython 3.14.10 on 20 November |
| DB-01/02/03 (identity, reader visibility, values) | PASS |
| UI-01–07 (pages and SQL parity; 6/7/4/5/2 queries for overview/details/events/values/history) | PASS |
| HTTP-01–06 (invalid input, absent/hidden rows, missing driver, login failure, timeout, recovery) | PASS |
| OBS-01, OBS-04, OBS-05, RES-01, RES-02 (events, timing, overlap, cleanup) | PASS |
| OBS-02 (native cleanup-failure event: `query_completed` with failure stage and cleanup flag) | NOT RUN |
| OBS-03 host part, HOST-01/02/03 | NOT RUN; deferred with hosting |

**Repeating a case:** use standard CPython 3.14 from `.local/venv314`, the private `.local/backend-validation/dashboard.cfg` selected by an absolute `DASHBOARD_CONFIG`, `DEBUG=False` and positive timeouts. Record versions, driver, server, authentication and commit; keep raw evidence under `.local/backend-validation/runs/`. The native connection and timeout probe is `.local/backend-validation/tools/native-probe.py` (`connect` or `timeout`, the latter a one-second timeout on `WAITFOR DELAY '00:00:05'` that must report HYT00/HYT01).

**Failure mapping:** SQLSTATE class `08`, `28000` and a missing or unloadable driver (`IM002`/`IM003`) give 503, `HYT00`/`HYT01` give 504, other database states a safe 500. On API routes the driver states and query-time `42000` (500) carry the nonretryable `database_configuration` code, and class `08` and `28000` stay retryable; legacy routes return the safe HTML error page with the same status. Hidden and absent executions return the same 404 after one zero-row lookup. Never make repeated bad-password attempts against a real account or create an outage to obtain a case.

**Hosting (deferred since 15 October 2026):** HOST-01 reproducible startup under the chosen server, runtime and service identity; HOST-02 restart, outage, shutdown and cleanup on that host; HOST-03 access, authentication, proxy, log redaction and transport; OBS-03 host, proxy, access and startup log redaction. The legacy Ubuntu/Python container is not current evidence.

Legacy semantics stay as they were: status cards use a `start_time` cohort while the list uses `created_time`; History's status path segment does not change its SQL scope; `*` and `all` become `%`.
