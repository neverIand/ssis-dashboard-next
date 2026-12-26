# Architecture

How the modernized dashboard is built and why. [The roadmap](roadmap.md) owns scope and phases, [progress](PROGRESS.md) owns status and open decisions, [the API contract](API_CONTRACT.md) and [OpenAPI](openapi.yaml) own the interface.

## Modules

Keep Python, Flask, pyodbc and checked-in SQL. Serve a read-only API and prebuilt browser assets from the same origin. Organize functions around operations; introduce a class only when its state and lifecycle belong together. No ORM, application database or framework migration.

| Boundary | Responsibility |
| --- | --- |
| `dashboard/__init__.py`, `config.py`, `wsgi.py`, `version.py` | Application construction, private configuration and the WSGI entry point |
| `browser_policy.py`, `observability.py` | Fetch Metadata isolation and response headers; safe log events and request-local timing |
| `api.py`, `api_validation.py`, `errors.py`, `timezones.py` | HTTP inputs, capabilities, safe response/status handling and display-zone validation |
| `frontend.py`, `templates/app/` | Native shells, validated packaged-entry assets, prefix-aware bootstrap URLs and the build-failure response |
| `executions.py`, `execution_order.py`, `navigation.py`, `metrics.py`, `timeline.py`, `inspection.py`, `executables.py`, `children.py`, `events.py`, `values.py`, `history.py`, `estimates.py` | Resource-specific query coordination and DTO assembly; opt-in active-run estimates with a bounded per-process cache |
| `db.py`, `query/` | Bound SQL, timeouts and ownership of each connection and cursor |
| `timestamps.py`, `serialization.py`, `cursors.py`, `paging.py` | Exact typed data, explicit JSON primitives, authenticated paging state and the fenced-paging steps the paged resources share |
| `changes.py`, `detector.py`, `stream.py`, `query/detector-*.sql` | Change detection and the change stream ([live updates](#live-updates)) |
| `ssis.py`, `views.py`, `filters.py`, `processors.py`, `validation.py`, legacy templates | Retained legacy presentation; the API shares the input error, event kinds and package status codes in `validation.py` |
| `legacy_navigation.py` | Opt-in translation of legacy bookmarks to native pages, without catalog reads |
| `web/src/entry-*.js`, `main.js`, `app.js`, `*-screen.js` | One build entry per page; `main.js` starts its screen, reports startup errors, disposes on `pagehide` and reloads on a persisted `pageshow` |
| `web/src/api.js`, `bootstrap.js`, `display.js`, `ui.js`, `theme-init.js`, `loading-space.js`, `mount-parts.js` | Same-origin requests and safe errors, metadata startup, typed display, shared controls, the pre-paint theme, reserved loading space and the rollback of a mount that fails partway |
| `web/src/selection.js`, `filters.js`, `table-order.js`, `catalog-search.js`, `navigation.js`, `range-editor.js`, `time-range.js` | Selection, filters, table order, catalog pickers and time ranges |
| `web/src/refresh-loop.js`, `refresh-pause.js`, `change-stream.js`, `live-updates.js` | One refresh owner per screen and its saved pause; the shared change stream |
| `web/src/overview.js`, `timeline.js`, `detail*.js`, `history*.js`, `render-*.js`, `chart-view.js` | Screens, their sections and renderers |
| `web/src/observation-page.js`, `events.js`, `executables.js`, `children.js`, `values.js` | The detail sections' queries and strict page readers; `observation-page.js` also checks the row order for the Overview, and the order, page metadata and text for History |
| `web/src/section-table.js`, `filter-picker.js`, `table-viewport.js`, `column-widths.js` | Shared table behaviour: paging, the Custom filter popover, sticky headers and steady column widths |

The initial mode is loopback under one configured SQL identity; browser headers cannot select it. Each query opens its own connection and reads live catalog views, so a cursor is not a database snapshot. Read-only access may create connection-local temporary tables and never modifies SSISDB objects or data.

## Data and legacy boundary

The legacy adapter stays beside the API until the native screens replace it. The API corrects mixed time cohorts, wildcard sentinels, formatted string types and unbounded reads without changing the legacy baseline. NULL timings and unknown numeric codes stay as they are; child invocations are observations; estimates stay separate from actual timing. [The contract](API_CONTRACT.md) owns the rules.

## SQL and resources

- Ordinary sorts seek and select the bounded page before metadata, logging and event enrichment. Global calculated sorts may compute keys over the whole cohort, with narrow working rows where measured. The measurement target is a 50-row execution page p95 below 1 s on the test network (the office measured 166 ms on 4 December over loopback without streams; the test-network measurement is still open); list pages are capped at 200 rows, and calculated sorts are measured separately. The warning/error sorts count a cohort holding at most a third of the catalog's visible executions by key lookups, and a larger one with a single recompiled statement that usually scans the message tables once.
- Event aggregation stays isolated from unrelated joins. Page-bounded event counts use a pre-created count table and `OPTION (FORCE ORDER, LOOP JOIN)`, which rules out the measured merge join that scanned the whole message table once per page row; it does not rule out every scan, so recheck the plan when the SQL or the volume changes ([summary](ACCEPTANCE.md#earlier-results); full study at `6197a34:docs/ACCEPTANCE.md`). An ordered `TOP` through `catalog.event_messages` that filters event columns can scan `internal.event_messages` from one end, reading every other execution's messages on that side. The child page therefore searches each gap between two page starts of one key from both ends in doubling ID ranges with closed bounds, under which the measured plans sought the event table within each range; each pass first moves the open ends to the execution's nearest messages by an ID-only seek on the operation index, and a `TOP` of each range's width keeps the read correlated (without one the optimizer read every ID of a large execution). Its 64-event windows take IDs from the operation index first and read the event columns once per captured entry. For a per-grant reader the view's permission check can run on every operation message a range covers, depending on the plan (13–14 December).
- A bounded result does not bound source scans, permission checks or history growth. Validate scans, rows, logical/LOB reads, spills, compilation, response size and elapsed time under representative identities ([workload protocol](ACCEPTANCE.md#workload-protocol)). Keep verified reductions in work despite noisy small-catalog timing unless they cause a material regression or disproportionate complexity.
- A fence and its page, and a resource's alternative forms (exact and pattern History), stay separate hand-tuned statements rather than SQL generated from one source. Their shared filter and projection are guarded by tests: the execution cohort predicate by its [text](../tests/test_cohort_predicate.py), History by running both forms and each form's fence and page over the same boundary fixtures in the [native suite](../tests/native/README.md) (D1 of the 12 December review). When another pair changes, compare it the same way.
- Use `RECOMPILE` only where measured plans justify it. Never modify system indexes, use internal-table permission shortcuts, `NOLOCK` or a result cache that hides work.
- Bind parameters; keep exact 100-ns timestamps (`CONVERT(datetimeoffset(7), ?)`), BIGINT strings and explicit serializers. Use `declared_parameters=True` only when the SQL declares every input type.
- Each query closes its cursor and connection, attempts both after a failure, and logs safe metadata after cleanup. Browser cancellation does not cancel SQL; driver timeouts bound it.

## Frontend

### Dependencies and browsers

Vanilla ES modules, native DOM/events/fetch, semantic HTML and authored CSS. Vite builds the assets; a chart or table library needs a demonstrated benefit in interaction, accessibility, maintenance, size and lifecycle, with licensing reviewed. No public font, script or analytics requests.

The floor is Baseline 2025 (Chrome/Edge 143, Firefox 146, Safari/iOS 26.2), with no older-browser polyfills. `theme-init.js` marks a browser without invoker commands and the header shows a notice; the page still starts. Theme colours are `light-dark()` tokens resolved by the root `color-scheme`. Pickers use `popover="auto"` with declarative invokers; info tips use `popover="manual"`. A shared positioner clamps top-layer panels to the viewport after `toggle`; owned popovers close on disposal.

`web/` owns the source and locked build inputs; the ignored `dashboard/static/app/` is generated and shipped with prepared deliveries, so runtime needs no Node. The Flask shell rereads the manifest, validates assets and runs no SQL; a missing or invalid build gives a safe 503 without disabling legacy, API or health routes.

### Security headers

Native shells send `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` and are `no-store`. Scripts and styles are external same-origin files, configuration is a non-executable JSON block, DOM writes are text only. Legacy pages and the shared 503 keep framing-only CSP; Fetch Metadata isolation, `nosniff` and `X-Frame-Options: DENY` apply everywhere. Only `/static/app/assets/*` responses are cached immutable for a year.

Request helpers allow only same-origin GETs inside the API base, reject redirects and validate envelopes, consumed fields and request IDs. Only fixed safe errors are shown. Metadata owns limits, statuses, sorts, capabilities and the display zone; its bootstrap has a 10 s deadline and manual Retry.

### Size budget

Each native page's initial load (its entry, the entry's static imports, their CSS and `theme-init.js`, summed as deterministic gzip-9 bytes) must stay within **64 KiB (65,536 bytes)**. Each lazy chunk may add at most **32 KiB (32,768 bytes)** beyond what the page already loaded. The total of all `.js`/`.css` and the authored source size are reported, not enforced (the user, 26 November and 1 December 2026). `python -m unittest tests.test_frontend_assets` checks the ceilings after `npm --prefix web run build`; `python -m tests.source_size` prints the totals; the 140-character JS line guard keeps normal formatting.

There is one build entry per page with shared chunks and one shared stylesheet. `render-tree.js`, the Tree tab's view, is the one lazy chunk: `tree-tab.js` imports it when the tab first opens, says "This part could not load. Reload the page." if that fails, without an automatic retry, and ignores an import that ends after disposal. The previous build's hashed files must stay available across a deploy.

### Layout

Soft grey light/dark tokens, system fonts, status colours with text labels and compact controls. System follows the OS; Light/Dark (`sd-theme`, applied before paint and synchronized across tabs) and the History chart's open state (`sd-history-chart`, read when the chart mounts) are the only persisted preferences. Content widens to 120 rem; narrow layouts scroll tables and tabs internally. Loading reserves header, status and table/chart geometry; keyed rows keep focus and scroll, and focus the user moved is never reclaimed. Geometry is checked in a browser, not inferred from DOM tests.

### Overview state

`overview.js` owns the applied selection, effective bounds, cursor paths, requests and generations; renderers own the DOM. Draft inputs, applied selection and display preferences stay separate.

- **URLs** hold the validated selection, sort, limit and relative preset tokens only. Exact catalog names are neither trimmed nor normalized; omitted scope means all, and a literal `all` stays selectable. A folder change clears its project. Invalid URLs clear the view and offer a reset.
- **Pickers** are lazy and cancellable: browse at `default_limit`; search scans at `max_limit` within `20 * default_limit` rows per action, with explicit continuation; 15 s per request.
- **Created bounds** use the display zone. Date-only ranges include both dates; timed upper bounds are exclusive. DST gaps are rejected and repeated times need an explicit occurrence. Relative presets (`created=24h|7d|30d|180d|today`) are anchored on the server's time plus monotonic elapsed time.
- **A cycle** reads executions, then the all-status summary, then the timeline if open, each with a 30 s deadline. The list supplies exact bounds; cards ignore the selected status. A list failure stops the cycle; a summary failure does not stop the timeline.

| Trigger | Page behaviour |
| --- | --- |
| Selection, order or size change | Clear data and cursor paths; page one; reject obsolete generations. |
| Refresh page one | Re-resolve relative bounds, keep explicit ones, take a new upper fence. |
| Refresh a later page | Replay its cursor with the original bounds and fence. |
| Expired or invalid cursor | Explain one first-page reset; further failure waits for the user. |
| Back/Forward within one document | Reuse a recent page path (at most eight kept). |
| Reload, navigation or persisted `pageshow` | Reload at page one from the URL, with the history entry's pause. |

All sorts are global server sorts with stable ties; pages are never reordered locally. Every screen order is a column header's, with no Sort select; orders without a column (Overview Ended, Environment and Logging level; event, observation and property IDs) stay in the API, and an Overview link naming one still loads it with no header marked. Summary links select statuses; Total clears status and Other selects the remaining codes.

### Refresh

One non-overlapping owner per screen runs manual refresh, polling, frames and visible return. The next cycle waits `min(300000, max(30000, ceil(cycle_ms * 5), failure_backoff_ms))`, with transient backoff 30/60/120/240/300 s; success resets failures and nonretryable errors stop automation. Manual Refresh is immediate and coalesces. Durations use the monotonic clock.

Pause survives selection changes and is kept per browser history entry (`history.state`); new entries inherit it, a typed URL or new tab starts unpaused. Back or Forward between two entries of the same open document (Overview selections, History scopes) keeps the live pause and records it on the entry reached; only a document that loads an entry (reload, navigation from another document, a persisted `pageshow`, which reloads) takes the pause saved there. The user kept this rule on 12 December (D3). Hidden documents schedule nothing; an eligible visible return starts one cycle only if none has completed yet or the delay has elapsed since the last completion, otherwise it keeps the original due time; a frame still pending from before the tab hid makes the return refresh at once unless failure backoff is running. Whether the return is due is judged by the deadline in force then: a hidden tab has no stream, so the delay is recomputed from the interval (stretched by a slow read or a backoff), not the calibration. With live updates on, the return's new or joined stream also sends a `resync`, which requests a refresh by the rules of [the client](#client). Work active on return counts as the refresh. Everything is disposed together on `pagehide`.

Transient failures may keep labeled prior data in the same authorized scope; a changed selection clears it, malformed data clears the resource, and 401/403 clears the page. Refresh patches keyed rows and keeps scroll and focus.

The timeline consumes server-defined UTC/calendar buckets with zero filling. Before it reads, the client checks the page's window against `max_timeline_buckets` hours: a longer window makes Hour unavailable and switches an open Hour timeline to Day, so that read asks for Day. An Hour request that reaches the server is strict: a window that fits that check but intersects more than `max_timeline_buckets` hour buckets (it does not start on the hour, for example) is refused (400), never downgraded. Stacked bars show succeeded, failed and other, with a table alternative. A fresh Overview starts with the timeline closed on Day; chart state stays out of URLs and storage.

### Execution detail and History

`/app/executions/{id}` is a database-free shell for a validated decimal ID; it loads metadata, then the authorized base execution. One detail owner holds the ID, generation, base observation, section state and refresh lifetime; an ID change rejects all late results. A missing, hidden or denied base stops automatic retries; a section denial clears only that section.

The active tab (Events, Executables, Tree, Package calls, Parameters, Overrides or History) is the only section a refresh reads: base, then that section. Disabled tabs explain their policy and send nothing. `section-table.js` shares controls, Retry, keyed rows, focus, scroll and disclosures across sections. Each section, the tabs, the History chart and the info tips check the nodes they need while mounting, and `mount-parts.js` disposes what the detail screen or a table already mounted when a later part throws, so served markup that lacks a required node stops the page with its start-up error instead of leaving listeners or requests behind. Optional nodes (the History return link, legacy links, tab notes, the earliest-error summary and individual summary fields) may be absent.

| Section | Boundary |
| --- | --- |
| Executables | Statistics-ID invocations with exact paths, nullable timings and their own result vocabulary; every column sorts from its header (`executableSorts` in `executables.js`). |
| Tree | The recorded executables in statistics-ID order, placed by the exact segments of `execution_path` (`tree.js`) and drawn as a box for each package, joined to the row that calls it; a package starts where `package_path` begins within the execution path, so its box needs no row of its own. A box stands for a package-start path, not a file: one file can have several boxes, and repeated calls at one path share one. It goes by the file name while the rows agree on one, or else by its name in the path. Its header shows only a row whose paths prove that it starts there, while all rows agree on the file; other rows at that place stand beneath it, and the same holds for the top of a tree. Where rows disagree about a start, or it falls on a numbered step, no box is made there and the step says so. A row names its package when its box is of another file, and says so when its package is not recorded or its paths do not place it in the package of its box. An ancestor without its own row, and an iteration, show no time or result of their own; an observation recorded at an iteration is a row beneath it. Steps of one parent follow the earliest start recorded at or beneath them, iterations their number. Loops and iterations start collapsed. An open loop with three iterations or more shows one of them (`iteration-dial.js`): its rows stand directly beneath the loop and keep their nodes from one iteration to the next, and the choice is the first failed iteration, else the newest, until the user makes one; a refresh keeps it. A loop that opened at its newest iteration without a failure, or was turned to its newest one, follows the newest, unless a step of the one on view is selected or the dial is being turned. What is opened or closed there holds for the same step in every iteration (`stateKey`). The time on the dial is the span from the earliest start to the latest end recorded in the iteration, unknown where one is missing. While the dial turns, the loop does not get lower and the frame is not scrolled, so that the dial stays under the pointer; rows and boxes below it move when an iteration holds more, or calls other packages. A row opens only the rows beneath it in its own box, and a called box is on view whenever its caller is. Within a box, a row that can open stands in a frame element with the rows beneath it, closed or open, so opening and closing moves no other row; a closed iteration's frame shows no border. Choices to open and close live in the view, by row key; Failed iterations only starts from a copy of them, leaves only the failed iterations on the dial, opens the way to each failure, also to those a refresh brings, except where the user has opened or closed a row there, and gives the original back. Each box is an ARIA tree named after its package, with its name in the path where that differs from the file, and the steps that call it, and its rows have one focus stop, each dial its own (its range input, and the buttons to the failures where it has them); the row that had the focus last is the selected one, and its details show above the diagram. The frame's greatest height is what the window has left below its place on the unscrolled page, or 300 px if that is more; a `ResizeObserver` on the page follows what grows above it, once per animation frame, and draws the lines again only when a box has another size than they were drawn for. Expand view fixes the panel over the window and makes the rest of the page `inert` and its tab panel no focus stop; Restore view, Escape, a closed tab or a tree that goes ends it. After painting, a called box is placed beside its row or below the box before it, and the lines are drawn, and `pan.js` scrolls the frame by dragging. Every refresh reads again from the first page, 200 rows a request up to 2,000, under the first page's `as_of` and highest ID, and publishes the read only when it is complete; a transient failure keeps the previous tree, any other clears it, and an expired page link starts the read again once. Unless the execution succeeded, one page of package calls follows (200, those without a confirmed end first). A package start is shown at its place only while no executable is recorded there; its state is a recording state, never a result or a running step. Starts that name different files name none of them. The calls go whenever the tree goes. A failure of that read leaves the tree and, if it is transient, the previous calls in place, is stated beside it and in the page's status, and counts for the backoff and Retry. |
| Package calls | Start-event observations; Start/end recorded versus End unconfirmed describes pairing, never child success; every column sorts from its header (`childSorts` in `children.js`); the API's observation-ID order has no column and the screen does not use it. |
| Events | Category plus applied literal search over the full source; text and coverage stay exact; Time is the only header order (the API's event-ID order has no column; event, source and message have no index within an execution, so they do not sort). |
| Parameters / Overrides | Independent pages; parameters ordered by `object_type` or name, then `execution_parameter_id`, either direction, optionally filtered by sets of scopes and data types (scope presets beside a Custom popover, `filter-picker.js`; a type selection runs its own statements, which check each row's type, as no index carries it); overrides by `property_id` or property path, then `property_id`, either direction (a path page finds the last row's path by its ID); the screen opens Overrides by path, as the ID order has no column. Sensitive, redacted, NULL, empty and truncated stay distinct. `values` gates both; `override_values` also gates override values. |
| History | Identity from the authorized base; every known status requested; its own order, cursor and paging; every column but Estimate sorts from its header (`historySorts` in `history.js`). |

A base read with a non-null `ended_at` lets the current cycle finish, then stops automatic refresh and Pause; manual Refresh and section actions remain, and a focused Pause hands focus to Refresh. A later running read restores eligibility and the prior pause. Fragments hold only the tab and event category; without one, a failed execution (status 4) opens Events/Errors when events and the errors kind are available, otherwise Executables. Tab changes replace history entries.

`/app/history` is independent of detail. Its URL holds the match mode (exact, or explicit `match=like` with legacy `*` translation), scope, statuses, order and limit. It selects the bounded ID page before enrichment and estimates each row from prior visible successes of that row's exact package. Both match modes compare names under the catalog collation; exact matching ignores trailing spaces and LIKE does not, so a pattern that spells a name literally can return fewer rows. No execution acts as an authorization proxy; hidden scopes give an empty collection. The loaded-page chart adds no requests; the table is its text alternative.

The `overview` return parameter is a validated selection, never an arbitrary URL. Search drafts and cursors never enter URLs or storage.

## Live updates

The detector and the stream are separate. SSE is the transport; WebSockets need a concrete bidirectional requirement.

### Detector

`detector.py` owns one polling thread per application, off by default (`LIVE_UPDATES_ENABLED`, which also turns on the stream where `runserver.py` serves it); `changes.py` holds its pure state. `wsgi.py` creates but never starts it; `runserver.py` starts it once, outside the reloader's watcher. It keeps polling even when the only open tab is an ended execution's detail page (the user, 7 December 2026: keep for now).

- **Seed** (`detector-seed.sql`): the highest visible operation ID as the mark, up to 257 newest active executions (statuses 1/2/5/8; 256 are kept and a 257th marks an overflow), the committed IDs among the newest 256 operation IDs, and which carried gaps have committed; a reseed looks for new gaps only above the replaced state's mark (in the whole lookback if the mark moved down), and each carried gap keeps its own window. It runs at start, after an outage longer than the gap window, after unexpected poll rows, and at most once per gap window while the state is incomplete.
- **Poll** (`detector-poll.sql`, one database call per page): up to 512 tracked IDs (active executions and ID gaps) and the next 201 operation IDs above the mark, looked up by key. A cycle reads at most five pages, publishes each as it is read, and continues without waiting while a backlog remains. Gaps are re-read for the gap window: the greater of 60 s and three intervals (60 s, twelve polls, at the default 5 s), counted from the end of the read that found them; a gap's final re-read is one that begins at or after its expiry. Overflow marks the state incomplete with a `resync`.
- **Events** (`created`, `changed`, `removed`, `resync`, carrying only ID, status and end time) enter a bounded log. A subscriber's cursor is `<generation>:<sequence>`; a cursor from another generation, newer than the log or older than it gets `resync` without SQL.
- **Health:** running and not stopping, seeded and complete, and a successful poll since the latest seed within the freshness bound (the greater of 15 s and three intervals), published under the condition lock; a seed clears the successful-poll mark, and `stop()` marks the detector stopping and wakes readers.
- **Limits:** it can miss an untracked ID outside the first seed's lookback that commits later, an ID that commits after its gap's last read, a terminal execution that changes again or is deleted, a `removed` execution that returns, and states that begin and end between polls. The calibration refresh corrects what falls inside the page shown.

### Stream

`GET /api/v1/changes` (`text/event-stream`) carries notifications only; pages refetch through the ordinary operations under current visibility. [The contract](API_CONTRACT.md#change-stream) owns frames, errors and admission. Exactly one frame opens each connection:

| Condition | Frame | Client action |
| --- | --- | --- |
| Detector stopping or unhealthy | `retry:` 30 s, then `stale`; the stream ends | poll |
| No or malformed cursor, a `resync` from the log, or the detector's own `resync` | `resync` | reload what it shows |
| A batch with events | `changes` `{"ids": null}` (anonymous) | refresh |
| Valid cursor, nothing new | `changes` `{"ids": []}` | count as live |
| Later, an empty read once a heartbeat is due (15 s since the last write) | comment heartbeat | none |

- **Anonymous frames:** every `changes` frame with events carries `{"ids": null}` until the user decides a catalog may name IDs (a terminal execution that becomes invisible could otherwise be named to a later subscriber).
- **Lifetime:** 300 s, ending with `retry:`; heartbeat 15 s; the browser reconnects with its last parsed ID, so a cut before a frame's blank line replays from the earlier cursor.
- **Capacity:** 4 streams per process by default (`CHANGE_STREAM_MAX_STREAMS`, 1–64), below the server's threads; one more gets 503 `stream_capacity`. On the development server a GET waits up to 2 s for a slot.
- **Admission:** loopback peers only (otherwise 404). A request with a `Sec-Fetch-Site` header needs `same-origin` (the rest of `/api/v1` accepts `none`, the stream does not); a request without that header is admitted, and an admitted GET counts against the same cap; HEAD and OPTIONS run the checks without taking a slot. `LIVE_UPDATES_ENABLED` turns on the stream with its detector under the development entry point `runserver.py`, and `/meta` then reports `capabilities.change_stream`; under `wsgi.py` the flag leaves the stream off (404) and the capability false.
- **Development-server write path:** `StreamingRequestHandler` gives every write what remains of a 30 s progress deadline, skips Werkzeug's post-response drain, waits up to 5 s for a reader to close after a complete stream, then resets every ended stream (linger 0) and only then releases the slot. A waiting stream peeks its socket every second, so a closed reader frees its slot within about a second; a reader that only half-closed reads on, and its later full close is found by a later check if it shows as a reset, otherwise at the next write. A stream holds a thread but never a database connection.
- **Workers:** one serving process with threads owns the only detector. Several workers would each poll SSISDB and give clients `resync` as they move; that needs a measured load and a routing decision first. Change cursors are positions, not signed tokens. The detector, its log and its generation must be created in the serving process: a host that loads the application before forking workers would give every worker the same generation.
- **Scope:** one detector serves one SQL identity. If hosting adds endpoint authorization or delegated identity, detectors are keyed by approved SQL scope and a subscriber's scope is rechecked at every reconnect. A stream ends at the earlier of its lifetime and a known expiry of the subscriber's authorization; a change of a detector's scope starts a new log generation and ends the streams opened under the old one. Bytes already buffered on the path can still arrive after authorization expires; the revocation delay is a hosting policy decision. A shared deployment also needs concurrency and connection-rate limits per authorized principal or scope.

### Client

`change-stream.js` keeps one stream per sharing group (browser profile, origin, application base and the client's protocol version, so tabs on different versions during a rollout use separate streams):

- The visible tab holding the group's `Web Lock` leads: it alone opens the `EventSource`, runs the 10 s handshake timeout, probes and sends `HEAD`, and relays its state and frames over a `BroadcastChannel`. Each term holds a second lock named for it, so messages from an ended term are never followed.
- Hidden tabs withdraw, so no stream runs while every tab is hidden. Every new `EventSource` opens without a cursor, so it opens with `resync`, or `stale` when the detector is unhealthy; a tab that joins a live group gets its own `resync`.
- When the stream is unavailable (non-200, `stale`, handshake timeout, repeated errors) tabs poll, and the leader probes on the 30/60/120/240/300 s backoff, at most one probe per group. After a probe that times out or whose source closes, `HEAD /api/v1/changes` checks admission: 401/403 stops probing; `stale` or an invalid frame goes straight to polling and the backoff. A tab leaves polling only after its own successful refresh on the current connection. The fallback passes to the next leader only as far as it heard it (one extra probe or `HEAD` at most; the user's decision, 3 December 2026).
- Without a secure context, `Web Locks`, `BroadcastChannel`, `EventSource` or `performance.now`, each tab polls.

`createRefreshLoop` treats a frame as a refresh request. The opening `{"ids": []}` of a reconnect with a cursor requests nothing; a reconnect can also open with the replayed changes or a `resync`, and an opening `stale` means polling, not a refresh. The first page load can already be under way when the opening `resync` arrives. Overview and History refresh on every `resync` and on every `changes` frame whose `ids` is null or not empty; a detail page on a `resync` or a frame that is anonymous or names its execution. Frames are counted per owner: frames during a read cause at most one more coalesced read, none when the position rule below serves them all, and a frame is cleared only by a successful full read begun after it or by that rule. Pause, visibility and the ended-execution rule still apply.

A frame needs no read that the page's data already reflects (the position rule). While the stream is served, every successful API response except the stream's own carries `X-Change-Cursor`, the detector's log position taken before its SQL ran: each event up to it was published after the poll that read it, so that data holds every change the detector had seen by then, and each later change comes as a later frame. A full read reflects the oldest position among its responses; a response without one, responses from two detector runs, or an Overview first page whose open-ended window (a relative preset, the default window or a start without an end) had its end fixed in the browser, by the preset or by bounds kept from a later page, give it none. Each frame carries its stream position, and a joining tab gets the position the leader last relayed. The frames not yet served, oldest first and only as far as each is in the read's detector run and at or before its position, are served by a full read when it succeeds, and as they arrive by the last successful full read while no other full read has begun and no read has failed since. The pending list keeps the last 64 frames; a dropped frame leaves a gap that no position bridges, so serving resumes only after a successful full read that began after it arrived. The last frame so served confirms coverage with its token. A frame without a position, or from another run, waits for a read begun after it, and so does every frame after it. So the opening `resync`, a join or a returning tab's `resync` costs no read when the page's read position reflects it, and one read when it is after that position or cannot be compared with it. The rule covers what the detector reports: a change in a detector blind spot ([limits](#detector)) or an execution created within the clock difference between the web server, which ends the default window, and SQL Server waits for the next refresh or calibration, as it does without a stream.

Each page's status label shares the title row with Refresh and Pause and shows a dot and one word: Live (green), Polling (green when live updates are off; amber after live updates fell back to the timer), Connecting or Reconnecting (amber), Paused, Retrying (amber), Stopped (red), and on detail Ended or Failed. The title gives the observation time and the reason. A page shows Live only once a refresh has confirmed the stream. While a new selection's first page loads, the label keeps its state instead of clearing.

### Budgets

Approved by the user on 2 December 2026, with the detector page caps (budgets 3 and 4) raised on 7 December; measured on the development server ([results](ACCEPTANCE.md#recorded-results)). Production values are set on the chosen server and proxy under the hosting hold.

| # | Budget | Value |
| --- | --- | --- |
| 1 | Detector poll interval | 5 s (kept by the user on 7 December: its database call's median was 8.3 ms, which is not what delays an update) |
| 2 | Change-to-frame latency | ≤ interval + 1 s at p95 (6 s) |
| 3 | Detector poll cost | Idle: no execution rows. Busy: ≤ 2,200 logical reads (`#ops` and `#det`) and ≤ 100 ms SQL per poll page |
| 4 | Detector seed | Only when the rules call for one; ≤ 1,600 logical reads (`#ops` and `#det`; table variables not counted) and ≤ 200 ms at 100,000 executions |
| 5 | Freshness bound | 3 poll intervals (15 s) |
| 6 | Heartbeat | 15 s; no idle disconnects on the chosen server and proxy |
| 7 | Stream lifetime | 300 s, ending with `retry` |
| 8 | Handshake timeout | 10 s to the first frame, then polling |
| 9 | Streams per process | 4, below the server's threads |
| 10 | Event log size | 1,000 events |
| 11 | `ids` size bound | 100 IDs per frame, else `null`; unused while frames are anonymous |
| 12 | Slow-client progress deadline | 30 s without write progress ends the stream |
| 13 | Reclaim deadline | Slot, thread, socket and buffered bytes at baseline within 30 s of a stream ending |
| 14 | Calibration refresh | 5 min for visible eligible pages with no active row |
| 15 | Probe backoff | 30 / 60 / 120 / 240 / 300 s, one probe per sharing group |
| 16 | Leader handover | A new leader streams within 2 s; no stream while all tabs are hidden |
| 17 | Browser connections | One stream per sharing group; with 1, 6 and 7 tabs every snapshot and refresh gets a connection within its deadline, and no data read waits for a stream to end |
| 18 | Ordinary API latency with streams open | p95 within 10 % of the same run without streams |

### Production

On the chosen authenticated proxy and server, the enabling gate is a test with compression and response buffering off for the stream: slow and stopped readers must produce back-pressure and end within the progress deadline, and resources must be reclaimed within budget 13 while API latency stays within budget 18. Repeat the recovery cases (including `stale` during a probe's refresh, which must leave the page polling until a later probe and refresh succeed), the capacity cases (1, 6 and 7 tabs, with the stream opening before and after the snapshot reads; record browser queueing, API latency, 503 counts and threads in use, counting detector reads apart from page refetches; no data read may wait for a stream to release its connection) and the transport cases and validate URL prefixes and idle timeouts; the heartbeat must stay below the shortest idle timeout on the path. Waitress 3.0.2 is a Windows candidate (`outbuf_high_watermark` counts every pending byte; `channel_timeout` skips busy connections; `send_bytes` above 1 can hold heartbeats). Until the gate passes, streaming stays off on that stack.

## Identity and hosting

`/api/v1/server` returns only the SQL server label legacy shows (`@@SERVERNAME`, or `DEMO` on SQL Azure), read once per page with a 10 s browser deadline and driver login and query limits of at most 5 s; a failure shows an unavailable label without retries. `/meta` stays database-free.

Legacy routes use Flask URL generation for every link and asset. Names containing `/` or `\` use the strict `/legacy/overview` and `/legacy/history` query aliases. Supported `?native=1` legacy URLs are translated before legacy handlers and SQL into prefix-safe redirects; unsupported input gets a database-free 409 with explicit choices ([mapping](legacy.md#bookmark-mapping)). Legacy history conversion keeps its actual 2/7 status scope. Exact Overview conversion stays conservative, and neither path queries SQL.

Local development binds to `127.0.0.1`; `runserver.py` refuses a `SERVER_HOST` that does not resolve only to loopback and binds the numeric address it checked, before the detector starts; the reloader's serving child checks the socket it inherits instead of resolving again (D2, 12 December). The Flask CLI is outside that check. Shared hosting needs an approved audience, an authenticated HTTPS proxy with no bypass and an approved SQL read scope. A shared SQL account exposes its scope to every authorized viewer; per-user rights need endpoint authorization or identity delegation. Trust proxy headers only through the configured boundary; no wildcard CORS or cross-user caches. API events and values are off by default; sensitive values stay NULL in SQL and serialization.

Hosting is deferred (15 October 2026). When resumed: choose the server, proxy, runtime, certificates and service identity and repeat native checks under that identity; review encryption settings for an ODBC Driver 18 migration; the legacy container is not current evidence.

## Rollout and rollback

Native and legacy pages coexist; local delivery does not retire legacy or change the homepage. Before shared deployment: settle the supported SQL/ODBC/platform matrix, resolve any local legacy customizations, test a separate binding, complete the identity, browser, workload and host checks, rehearse an explicit homepage switch and rollback, and keep the previous application and supported bookmarks. No SSISDB schema migration is needed. Preserve Apache-2.0 and dependency attribution. Publication follows the personal-fork-only repository workflow in `AGENTS.md`.

## References

[Flask factories](https://flask.palletsprojects.com/en/stable/patterns/appfactories/), [pyodbc connections](https://github.com/mkleehammer/pyodbc/wiki/Connection), [SSIS execution visibility](https://learn.microsoft.com/en-us/sql/integration-services/system-views/catalog-executions-ssisdb-database?view=sql-server-ver17), [ODBC encryption settings](https://learn.microsoft.com/en-us/sql/connect/odbc/dsn-connection-string-attribute?view=sql-server-ver17), [Vite builds](https://vite.dev/guide/build.html), [SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events), [Flask streaming](https://flask.palletsprojects.com/en/stable/patterns/streaming/), [Waitress design](https://docs.pylonsproject.org/projects/waitress/en/stable/design.html).
