# Roadmap

Scope authority for modernization on `dev-next`. [Progress](PROGRESS.md) owns status, open work and the user's pending decisions; [architecture](ARCHITECTURE.md) owns design and budgets; [the documentation index](README.md) lists the other documents.

## Product

The retained Flask/Jinja dashboard and the native `/app/` screens coexist over public `SSISDB.catalog.*` views. The native read-only API and screens provide exact scope/date/status filters, server-sorted bounded pages, in-place refresh and live updates, execution detail with searchable events and redacted values, and independent exact/LIKE package history with charts. Supported legacy bookmarks can open native pages.

Scope is project deployment and monitoring. Legacy `msdb` storage, package start/stop/rerun, SQL Agent administration and unrelated automation are excluded.

## Principles

1. Deterministic configuration, owned database resources, timeouts and safe errors.
2. A documented read-only `/api/v1` with typed data, access and redaction policy, global sorting and bounded pagination.
3. Vanilla ES modules and authored CSS on the Baseline 2025 browser floor (Chrome/Edge 143, Firefox 146, Safari 26.2; the user, 15–16 November 2026). Vite builds prebuilt assets. Libraries only when their benefit justifies them.
4. Preserve the legacy workflows (filters, detail, events, parameters, history, charts) and record intentional differences.
5. Update data in place, keeping selection, order, paging, scroll, focus and chart state.
6. Live updates through shared SSISDB change detection and SSE, with reconnect, resync, heartbeats, bounded queues, visible connection state and polling fallback.
7. Validate parity, permissions, builds, database work, resources, stream capacity and rollback before retiring legacy.

## Holds

- **Hosting** (15 October 2026): service/container, production identity, proxy, HTTPS, logging and stream capacity are deferred. Streams run only on the loopback development server, off by default, never from `wsgi.py`.
- **Unavailable environments** (18 October 2026): checks that need conditions not available locally stay parked.

Local work may continue under both holds, but they do not turn unobserved conditions into passes or authorize shared deployment.

## Delivery phases

| Phase | Deliverable | Status |
| --- | --- | --- |
| 0 — baseline | Workflow/field parity, intentional differences, real query and identity baseline | Complete locally |
| 1 — backend | Factory and configuration, pinned runtime, owned resources, safe failures, legacy adapter | Complete locally; hosting deferred |
| 2 — Stage C API | Read-only operations, typed SQL/JSON, bounded pages, access/redaction, workload and resource acceptance | Complete locally; reader and environment gates open |
| 3 — first native screen | Overview, filters, list, navigation, in-place refresh | Complete locally; real browser lifecycle gates open |
| 4 — parity | Detail, sections, charts, keyboard/responsive behaviour, supported URL mapping | Complete locally; environment acceptance open |
| 5 — live updates | SSE to Overview, detail and History with recovery and polling fallback, on the development server | Complete on the development server; production streams stay under the hosting hold |
| Alpha (current) | Version 0.7.0 (alpha), then 0.7.1 (18 December: sortable column headers), 0.7.2 (20 December: UI smoke-test fixes), 0.7.3 (22 December: Parameters filters and speed, full-review fixes, dependency updates), 0.8.0 (26 December: the tree view, plainer UI wording), 0.8.1 (27 December: clearer tables, charts and failed reads, one control height), 0.8.2 (28 December: no flash at a refresh, errors of a failed step in one press, exact words for each status), 0.8.3 (29 December: faster list of errors, hatched disabled steps in a package file, small fixes in the older pages), 0.8.4 (30 December: messages of any step, filters on the steps, opening an execution by its ID, keyboard and screen reader fixes), 0.8.5 (31 December: a timeline of one execution, toolbars in one order, the caller of an execution, forced colours, larger package files), 0.8.6 (1 January 2027: the selected step and the place of the page stay when the view or the tab changes, a faster check for changes that no longer misses an execution just being created) and 0.8.7 (2 January 2027: the Packages view of the Overview, the Overview and History faster in large catalogs), the standalone repository, favicon, native-first readme and documentation | Entered 15 December 2026 (the user) |
| 6 — tree view | A Tree tab on the execution page built in the browser from the recorded executables (6a), package starts and ends in it (6b), then a view of a local `.dtsx` file that is read only in the browser (6c); it respects observation and paging limits rather than infer missing relationships | Complete locally, 22–26 December 2026: 6a, 6b, the file view (6c.1) and the execution on it (6c.2) ([phases and open checks](PROGRESS.md#tree-view)) |
| 7 — cutover | Prebuilt install, resolved parity/load/host gates, bookmark decisions, rollback rehearsal, explicit homepage switch, then removal of the legacy UI | — |

Alpha does not change the homepage, retire legacy pages, lift the hosting hold or close environment gates.

## Next

1. **During alpha:** Phase 6 (22 December 2026, the user); the user chooses what follows it among the items below. New features are built on their own branch from `dev-next`, in phases when they are complex (the user, 22 December). From alpha (15 December 2026) the legacy pages receive no further updates; when to remove them (possibly 1.0) is still open.

## Later

- A local SQL Server in a container with a sample catalog and SSIS projects, so a test instance can be started with known data.
- Small design improvements (icons, alignment), checked on that test instance by a model with interactive browser access; update the collaboration contract so that such a model checks the UI.
- Chart library research (a lightweight library with interactive legends), including whether one could help the tree view (on hold; any library beyond a very small one needs a lazy chunk).
- Tree view after its first version: merging the tab into Package calls and perhaps Executables (sketched on 30 December 2026 and put on hold by the user: [progress](PROGRESS.md#next-actions)); single tasks that are running (a new event query); totals from the server for executions beyond the row limit; opening a whole `.ispac`.
- Tables: columns sortable where a bounded page can be selected at a reasonable cost (the readers, API and SQL accept each as a sort key), with the sort control in the column header instead of the Sort dropdown. Events keep Time only: their event, source and message have no index within an execution (18 December, the user's decision; a source filter can follow if grouping by source is missed; [progress](PROGRESS.md#completed-work)).
- Duration forecasting beyond the current estimates; richer table/chart interaction and package-call navigation when measured use justifies them.
- Package reruns from the UI would need a new write and identity scope; outside the current read-only roadmap.
- Hosting, when the user lifts the hold (optional).
- **Parity check with Azure Data Factory monitoring (the user, 22 December 2026):** before building anything from it, research its monitoring thoroughly and compare it with the dashboard feature by feature. The findings below come from one page of its documentation, [Visually monitor Azure Data Factory](https://learn.microsoft.com/en-us/azure/data-factory/monitor-visually) (last updated 5 August 2026), and some of its screenshots, several of them from 2020; no live factory was seen. Things may have been missed or may change, so read the documentation again then, include its other monitoring pages and Data Factory in Microsoft Fabric, which Microsoft calls the next generation, and look at a live instance if one is available. No finding is a decision to build it.
  - **Gantt view of one execution:** built on 30 December as **Timeline** in the Tree tab, from the rows that the tab already reads ([progress](PROGRESS.md#completed-work)). SSISDB writes a step's row only when the step has ended, so a running step has no bar.
  - **Gantt view of many executions:** a row for each package over several days would show overlapping and missed runs. It needs a bounded query of its own, and short runs become slivers on a long range.
  - **From a failed step to its error:** Data Factory opens the message from the activity's row. Here the reader looks for it in Events. Done on 27 December: the Tree tab opens a step's errors through a filter by execution path ([progress](PROGRESS.md#completed-work)).
  - **Who started a run:** its Triggered By column. Done on 30 December on the user's decision: execution detail shows the caller, the lists do not ([progress](PROGRESS.md#completed-work)).
  - **Already covered here:** refresh (the page says that it has no automatic refresh), a run's duration against its usual one (on each History row), and nested packages and loops (its screenshot shows a flat graph).
  - **Not applicable as seen:** reruns (outside the scope; no link between a rerun and its original is known in SSISDB), the consumption report (Azure billing), annotations and user properties (no direct equivalent in SSISDB) and alerts (would need hosting).
