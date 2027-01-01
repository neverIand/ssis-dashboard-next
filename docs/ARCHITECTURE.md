# Architecture

Keep this page to decisions, the reason for each and the boundary it sets. How a part works belongs in the comment at the head of its module. The page with all details, before 30 December 2026, is at `3b9f7c3:docs/ARCHITECTURE.md`.

## Modules

Python, Flask, pyodbc and checked-in SQL serve a read-only API and prebuilt browser assets from one origin. Functions are organized around operations; a class appears only where state and lifecycle belong together. There is no ORM, application database or framework migration.

| Layer | Where | Responsibility |
| --- | --- | --- |
| Application | `dashboard/__init__.py`, `config.py`, `wsgi.py`, `browser_policy.py`, `observability.py` | Construction, private configuration, browser isolation, safe logs |
| API | `api.py`, `api_validation.py`, `errors.py` | Inputs, capabilities, safe responses |
| Resources | `executions.py`, `events.py`, `history.py` and the other modules named after their resource | One query coordination and response per resource |
| Data access | `db.py`, `query/`, `timestamps.py`, `serialization.py`, `cursors.py`, `paging.py` | Bound SQL, owned connections, exact types, signed paging state |
| Live updates | `changes.py`, `detector.py`, `stream.py` | Change detection and its stream |
| Legacy | `ssis.py`, `views.py`, `filters.py`, `processors.py`, `legacy_navigation.py`, legacy templates | The retained pages and the translation of their bookmarks |
| Native shells | `frontend.py`, `templates/app/` | Database-free pages that name the packaged assets |
| Browser | `web/src/` | One entry per page. A screen's owner holds state and requests, its renderers hold the DOM, and all tables share one set of controls |

## Data and legacy boundary

- The dashboard never modifies SSISDB. Each query opens its own connection and reads live catalog views under one configured SQL identity, which browser headers cannot select. A cursor is therefore not a snapshot of the database.
- Data is shown as recorded. Missing timings and unknown codes stay as they are, calls of packages are observations, and an estimate is never mixed with an actual time. Nothing infers a result that SSISDB does not hold.
- Exact values survive the way to the browser: 100-ns timestamps, BIGINT as strings, explicit serializers.
- The legacy pages stay beside the API, unchanged, until the native screens replace them. The API corrects their mixed time cohorts, wildcard sentinels and unbounded reads instead of inheriting them.

## SQL and resources

- The Overview's list seeks and selects its bounded page by a column of the execution before it adds counts and logging levels. Only a global calculated sort may compute over the whole cohort. A resource without an index for an order, such as History by time or Executables by name, reads its own scope or execution once and keeps the page in a top-N sort.
- Event aggregation stays apart from unrelated joins, since a join chosen badly there reads the whole message table.
- A bounded result does not bound scans, permission checks or growth. Measure the work under representative identities ([workload protocol](ACCEPTANCE.md#workload-protocol)). The target is a 50-row execution page below 1 s at p95 on the test network; the real environment measured 166 ms over loopback, and the test network is still open.
- Statements that answer the same question in different forms (exact and pattern History, a fence and its page) are tuned by hand and kept separate. Tests compare them, instead of one source generating both (D1 of the 12 December review); when another such pair changes, compare its shared filter and projection the same way.
- The page of package calls pairs all starts of the execution before it takes its page, in every order, because an ordered search through the message view can read the messages of other executions too ([measurements](PROGRESS.md#completed-work)).
- No changes to system indexes, shortcuts around permissions, `NOLOCK` or result caches that hide work. `RECOMPILE` only where measured plans justify its cost.
- Every query closes what it opened, also after a failure. A browser that leaves does not cancel SQL; driver timeouts bound it.

## Frontend

### Dependencies and browsers

Vanilla ES modules, native DOM and authored CSS, built by Vite. A library needs a demonstrated benefit in interaction, accessibility, maintenance, size and lifecycle, and a licence review. Nothing is requested from public hosts.

The floor is Baseline 2025 (Chrome/Edge 143, Firefox 146, Safari 26.2) without polyfills. An older browser gets a notice, not a refusal. In return the pages use what the platform offers, such as popovers opened by their buttons, `light-dark()` colours and container queries.

`web/` owns source and locked build inputs. The generated assets ship with a delivery, so the server needs no Node; a missing or invalid build gives a safe 503 and leaves the legacy pages, API and health routes working.

### Security headers

Native shells send a strict Content Security Policy: everything from the same origin, no inline scripts or styles, no framing. The DOM is written as text only. Requests go only to the same origin, inside the API's base, and only fixed, safe error texts are shown. Fetch Metadata isolation and framing protection cover the legacy pages as well. Native pages are never cached; only hashed assets are, for a year.

### Size budget

Each native page's initial load, in deterministic gzip-9 bytes, must stay within **64 KiB (65,536 bytes)**, and each lazy chunk may add at most **32 KiB (32,768 bytes)**. The total and the source size are reported, not enforced (the user, 26 November and 1 December 2026). `python -m unittest tests.test_frontend_assets` checks the ceilings after a build.

There is one entry per page with shared chunks and one shared stylesheet. The views of the Tree tab are the lazy chunks, with a stylesheet of their own. The hashed files of the previous build must stay available across a deploy.

### Screens and state

- **State lives in the URL.** On the Overview and standalone History a selection, its order and its size are in the address, so a page can be linked, reloaded and gone back to. In execution detail only the tab and the event category are; the order and size of a section stay in memory. Search drafts and cursors never are. The theme and whether the History chart is open are the only stored preferences.
- **The server sorts and pages.** A table keeps the server's order; only the History chart arranges its copy of the page by time. A sort is a column's header. Orders without a column stay in the API, and Overview links that name one still work.
- **One view reads.** The Overview shows executions or packages, each with an owner of its own. They share the filters, the address and the refresh controls, and the one that is not on the page reads nothing. In the Packages view the rows wait neither for earlier runs nor for error messages, which are reads of their own.
- **Generations.** Each change of selection starts a new generation, and an answer to an older one is dropped.
- **Failures keep what is still true.** After a refresh that fails for the moment, the previous data that still answers the same question stays, labelled; a page move that fails clears it. Malformed data clears the resource, and a denial clears what it covers.
- **Refreshing disturbs nobody.** Rows are patched in place, focus and scroll stay where their place still exists, and loading reserves its space.
- **Detail reads one section.** A refresh reads the execution and the active tab, nothing else. Once an execution has ended, automatic refresh stops.
- **History is independent of detail.** It selects its page of IDs before it enriches them, and no execution stands in as proof of access to others.

### Refresh

One owner per screen runs every refresh: manual, timed, from the stream, or on return to the tab. Cycles never overlap. The timer waits 30 s, or five times what the last cycle took if that is longer, and backs off after failures, never beyond 300 s. With a live stream it waits for budget 14 instead while nothing on the page is active. A hidden page schedules nothing.

Pause belongs to the entry in the browser's history. Moving between entries of the same open document keeps the live pause; only a document that loads takes the saved one (the user, 12 December, D3).

### Execution tree and package file

The Tree tab has three views, and none guesses:

- **Recorded** builds the tree in the browser from the executables that SSISDB recorded, placed by the exact segments of their path. A step or package without a row of its own shows no time or result. It reads at most 2,000 rows and publishes only a complete read. Package starts add what was called but has no executables yet; they are recording states, not results.
- **Timeline** puts the same tree on a time axis and reads nothing more. SSISDB records a step only when it has ended, so the timeline of a running execution holds what has finished, and a time without a step is marked only for an ended execution whose rows are all loaded.
- **Package file** draws a `.dtsx` file that the user opens. It is read in the browser and never sent or stored. Steps stand where the designer placed them; the lines are routed anew, since the file's own fit only its own layout. An unsupported format or an invalid structure is refused with a reason; steps without a position are arranged, and what is left out is reported. Results of the execution are matched by file name and path; a step without a match says so, and a match does not prove that this version of the file ran.

The views share the frame and the way to a step's messages; Recorded and Package file also share the dial for loops.

## Live updates

The detector and the stream are separate, and the stream carries notifications only: pages fetch data through the ordinary API, under current visibility. Server-Sent Events are the transport; WebSockets would need a real two-way requirement. All of it is off by default and runs only on the loopback development server, from `runserver.py` and never from `wsgi.py`.

### Detector

One thread per application polls SSISDB, whatever the number of open pages. It follows the highest operation ID, the active executions and the gaps between IDs, since an ID can commit late and SSISDB commits an operation before its execution. What it finds goes into a bounded log of events with increasing positions; a subscriber whose position cannot be replayed is told to resync.

It can miss changes outside what it follows: an ID that commits after its gap was last read, or late below the first seed's lookback; an ended execution that changes again or is deleted; one reported as `removed` that becomes visible again, for example when a permission returns; a state that begins and ends between two polls. A slow calibration refresh corrects what falls on the page shown.

It keeps polling when only the page of an ended execution is open (the user, 7 December 2026: keep for now).

### Stream

[The contract](API_CONTRACT.md#change-stream) owns frames, errors and admission.

- **Frames name no executions** until the user decides that a catalog may: an ID could reach a later subscriber who may not see that execution.
- **Every stream ends.** It has a lifetime, a heartbeat and a limit for slow readers, and holds a thread but never a database connection. The number of streams stays below the server's threads.
- **The development server owns the write path** of a stream (`StreamingRequestHandler`), so that a stalled or departed reader gives its slot back.
- **One serving process owns the detector.** Several workers would each poll and send clients back and forth between logs; that needs a measured load and a routing decision first. The detector must be created in the process that serves: workers forked after it would all carry the same log generation.
- **One detector serves one SQL identity.** With delegated identity or authorization per endpoint, detectors are keyed by the approved SQL scope and every reconnect checks the subscriber's scope again. A stream ends at the earlier of its lifetime and a known expiry of that authorization. When a detector's scope changes, a new log generation starts and the streams of the old one end.

### Client

Tabs of one browser share one stream. The visible tab that holds a Web Lock leads and relays frames to the others; no stream runs while all tabs are hidden. Without the needed browser features, or when the stream fails, tabs poll, and one probe per group looks for the stream again. A new leader takes over the fallback only as far as it heard it, at the cost of one extra probe or `HEAD` at most (the user, 3 December 2026).

A frame is a request to refresh, not data. Frames that arrive during a read cause at most one more. None is needed when the page's data already reflects the frame's position: while the stream is served, each successful API response except the stream's own carries the position the detector had reached before its SQL ran (`X-Change-Cursor`). An execution created within the clock difference between the web server, which ends the default window, and SQL Server waits for the next refresh. A page is called Live only after a refresh has confirmed the stream.

### Budgets

Approved by the user on 2 December 2026, with budgets 3 and 4 raised on 7 December, and measured on the development server ([results](ACCEPTANCE.md#recorded-results)). Code and records cite them by number. Production values are set on the chosen server and proxy.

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

Streaming stays off on a production stack until a test on the chosen authenticated proxy and server passes, with compression and response buffering off for the stream:

- Slow and stopped readers produce back-pressure and end within budget 12; resources return within budget 13 while API latency stays within budget 18.
- Recovery cases, including `stale` during a probe's refresh, which must leave the page polling until a later probe and refresh succeed.
- Transport over the whole path: heartbeats, the normal end of a stream, a broken connection, and reconnecting with the last ID received.
- Capacity with 1, 6 and 7 tabs, the stream opening before and after the first reads. Record browser queueing, latency, 503 counts and threads, with detector reads counted apart.
- URL prefixes, and idle timeouts longer than the heartbeat everywhere on the path.

A shared deployment also needs limits on streams and connection rate per authorized principal or scope. How long bytes already buffered may arrive after authorization ends is a hosting policy decision. Waitress 3.0.2 is a candidate on Windows: `outbuf_high_watermark` counts every pending byte, `channel_timeout` skips busy connections, and `send_bytes` above 1 can hold heartbeats back.

## Identity and hosting

- **Local by default.** `runserver.py` binds only to loopback and refuses any other host (D2, 12 December). The Flask CLI is outside that check.
- **Shared hosting is deferred** (15 October 2026). It needs an approved audience, an authenticated HTTPS proxy without a bypass and an approved SQL read scope. A shared SQL account shows its scope to every viewer; rights per user need endpoint authorization or identity delegation.
- **No trust by header.** Proxy headers count only through the configured boundary. There is no wildcard CORS and no cache across users.
- **Sensitive data is opt-in.** Events and parameter values are off by default in the API, and sensitive values stay hidden in SQL and in the response.
- **Old bookmarks keep working.** Legacy addresses that ask for the native pages are translated without SQL; one that has no exact equivalent gets a page with choices instead of a guess ([mapping](legacy.md#bookmark-mapping)).

When hosting resumes: choose server, proxy, runtime, certificates and service identity, repeat the native checks under that identity, and review encryption for ODBC Driver 18. The legacy container is not current evidence.

## Rollout and rollback

Native and legacy pages coexist; a local delivery neither retires legacy nor changes the homepage. Before shared deployment:

- settle the supported SQL, ODBC and platform versions and any local changes to the legacy pages;
- test on a separate binding and complete the identity, browser, workload and host checks;
- rehearse an explicit switch of the homepage and its rollback, and keep the previous application and the supported bookmarks.

SSISDB needs no migration. Apache-2.0 and dependency attribution are preserved. Publication follows `AGENTS.md`.

## References

[Flask factories](https://flask.palletsprojects.com/en/stable/patterns/appfactories/), [pyodbc connections](https://github.com/mkleehammer/pyodbc/wiki/Connection), [SSIS execution visibility](https://learn.microsoft.com/en-us/sql/integration-services/system-views/catalog-executions-ssisdb-database?view=sql-server-ver17), [ODBC encryption settings](https://learn.microsoft.com/en-us/sql/connect/odbc/dsn-connection-string-attribute?view=sql-server-ver17), [Vite builds](https://vite.dev/guide/build.html), [SSE](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events), [Flask streaming](https://flask.palletsprojects.com/en/stable/patterns/streaming/), [Waitress design](https://docs.pylonsproject.org/projects/waitress/en/stable/design.html).
