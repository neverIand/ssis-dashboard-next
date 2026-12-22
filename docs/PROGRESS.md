# Implementation progress

Updated 21 December 2026. Development base: `dev-next`. [Roadmap](roadmap.md) owns scope and priorities; [architecture](ARCHITECTURE.md) owns design. This file owns current status, open work, user decisions and acceptance gates. Completed work keeps one index line; its full record is in Git: through 21 December 2026 at `bdb5b6a` (`git show bdb5b6a:docs/PROGRESS.md`), through 4 December at `718fb00`, through 1 December at `42ace55`, through 15 November at `6180174`, through 25 October at `864ec53`, and before the 17 October consolidation at `36b48f8`.

## Current status

| Area | Status |
| --- | --- |
| Release | 0.7.2 (alpha), 20 December 2026 (UI smoke-test fixes: custom date ranges reopen as dates, narrow table layouts; the user's word); 0.7.1 on 18 December 2026 (sortable column headers); alpha entered with 0.7.0 on 15 December 2026 on the user's word ([roadmap](roadmap.md#delivery-phases)); the standalone public repository is `neverIand/ssis-dashboard-next`. |
| Backend and read-only API | 16 GET operations, 12 execution sorts, an exact package filter and opt-in active-run estimates, implemented locally, plus the change stream, an optional 17th GET served only by the development entry point. Stage C stays open for reader and representative-environment acceptance. |
| Native screens | Overview, execution detail and History with legacy bookmark mapping (P4.1a–P4.7c, G01/G02/G05) and the later UX and office-feedback rounds, complete locally. This does not approve legacy retirement or a homepage switch. |
| Live updates (Phase 5) | Complete on the development server (P5.3a–f, 2–4 December); on 7 December the user raised the detector page caps (budgets 3 and 4) to 2,200 and 1,600 ([summary](ACCEPTANCE.md#earlier-results)). The proxy idle timeout (budget 6) stays NOT RUN and production streams stay under the hosting hold. |
| SQL performance | Complete locally: the page-bounded event counts (4 December; the office execution page's p95 fell from 1,364 to 166 ms over loopback without streams), detail event counts (5 December) and cohort-wide warning/error sorts (10 December); plan reuse studied with no change. Reader timings, pattern History and plan behaviour as the office catalog grows are on the [next office run](ACCEPTANCE.md#next-office-run), after the office server's upgrade; they follow the close-out (the user, 11 December). |
| Environment and hosting | Unavailable-environment acceptance stays parked (18 October instruction); hosting and production streams stay deferred (15 October instruction). Local checks do not close these gates. |

**Latest verification.** On 21–22 December, with the updated dependencies, Python ran 696 tests (50 opt-in skips), the native suite its 50 against the local SSISDB, and Node 947, all passing. On 10–11 December managed Edge and Chrome on the office VDI passed the [office browser subcases](ACCEPTANCE.md#office-browser-run-10-december-2026) and the [follow-up](ACCEPTANCE.md#office-follow-up-11-december-2026), and the [administrator SQL sample](ACCEPTANCE.md#office-administrator-sql-sample-11-december-2026) measured Overview and History in the office. Locally, live updates passed across real Chrome tabs and the cohort-wide warning/error sorts passed with the native tests against the local SSISDB ([records](ACCEPTANCE.md#earlier-results)).

## Waiting on the user

| Decision | Context |
| --- | --- |
| Full-project review fixes | From the 12 December review: batch F and the rest of B ([next actions](#next-actions)). Everything from the 21 December review is done. |
| Full-review leftovers | R-14 at cutover (the native event-kind tuple and two legacy links). R-05/D7: the user chose A on 20 December and will cap `max server memory` on the local `SSISDEV` instance; until then, local timings can include plan evictions. Records: `.local/reports/reviews/20261109-full-review-claude-opus-5-5/decisions.md`, `.local/reports/reviews/20261110-full-review-claude-fable-5-2/decisions.md`. |
| Named stream frames | Frames stay anonymous; a comparison of anonymous and named frames comes later. Authorization expiry waits for the hosting policy. |
| Chart library (J5/L3) | On hold: a lightweight library with interactive legends. The user judged ECharts too heavy (7 December); small features such as interactive legends favour a specialised library, since adding them to in-house chart code adds maintenance (repeated 21 December, for later). Axis design and selecting narrow bars on long ranges remain open. A candidate that needs a lazy chunk also needs its load/failure state and previous-build asset retention. |
| Capability defaults (21 December) | The user asked whether `API_EVENTS_ENABLED`, `API_VALUES_ENABLED` and `API_OVERRIDE_VALUES_ENABLED` are off for performance. They are not: they are a disclosure policy (event text and nonsensitive values can hold server names, paths and data, and a shared SQL identity shows its whole scope to every viewer; [contract](API_CONTRACT.md#transport-and-local-access)). While the legacy pages are served they show the same text and values ungated, so the flags only narrow exposure after cutover or under hosting. Open: keep the shipped defaults off (a local `config.cfg` turns them on), or turn them on by default and revisit at the hosting gate. |
| Tree view second opinion | The user's TODO (21 December): ask Codex gpt-6.3-astra about the Phase 6 feasibility study (`.local/reports/backend/20261218-tree-view-feasibility/README.md`): the basic tree from SSISDB, the detailed `.dtsx` view processed in the browser, and where it lives (its own tab first; later merged into Package calls, perhaps Executables). Runs on the user's word. |
| Accessibility batch (K8, N-10) | High contrast was tried in the office on 25 November and closed for now. Reduced motion and the forced-colors row marker passed local Chrome emulation. Screen-reader checks including the live status line and refresh-progress announcements remain open. Office checks with reduced motion on and off are low priority: Windows animations lag on the user's CPU-only VDI (7 December). |
| `.local` leftovers | Five Codex scratch folders this account cannot read, the root `.venv`, the empty `collab-access/` and the stale `design-system-gallery` launch entry; `npm-cache/` stays (the user, 2 December: later; 20 December: decide at the next `/local-tidy`). |

## Next actions

- [ ] **Detector poll time (the user, 21 December; later):** the log shows `detector-poll.sql` at about 8.3 ms with no rows. A probe on the local SSISDB (`.local/tmp/detector-poll-split-20261221-01/`, 200 calls each, medians) put a pooled connect at about 2 ms and the poll on an open connection at 8.8 ms, against 0.5 ms for `SELECT 1`; `STATISTICS TIME` reports about 1 ms of compile and 0 ms of execution, so most of the time is outside the statements' own execution (the catalog views' permission checks or per-call recompiles are the suspects). Declaring and shredding the empty XML list alone cost 3.7 ms. At the 5 s interval this is about 0.2% of one connection. Look again if the interval shortens or the office poll is slower.
- [ ] **Detector gaps (12 December review, rest of batch B; the user's choice to leave it):** a reseed at the gap limit can drop an open carried gap for a new one; a mark that moves down drops a carried gap above it and can reopen one that had its final read (both need a record of examined IDs); and while the state stays incomplete, seeds slower than the window can run back to back, as the reseed timer starts at a seed's start.
- [ ] **Name fidelity (12 December review, batch F, R-06):** waits for a real example or a paired-name browser fixture. The user's decision (D4): a catalog name the single-line Exact field cannot hold is shown as unavailable with an explanation (`.local/reports/reviews/20261212-full-review-gpt-6.3-astra/decisions.md`).
- [ ] **Reader SQL candidates (later):**
  - Package calls: the candidate selection and the forward and backward pairing walks can read every message on one side through the view and, with some permission plans, dominate a reader's page.
  - History and Overview: the final visibility recheck checks permission on the whole catalog (6.3 s of a History page for a granted reader at 20,000 executions).
  - Parameters: choosing a page by name or type can check permission on each qualifying row, far more than the page holds, for a granted reader (the first page by name takes about 0.7 s at 2,000 parameters), and a type selection can scan the table instead of seeking.
- [ ] **Layout shift between pages:** recheck it from time to time, tables above all (the user, 21 December). A short last page can still move Status by 1–2 px.
- [ ] **History's status popover:** a possible move onto the shared `filter-picker.js`, which was modeled on it.
- [ ] **Temporary picker placement (15 December):** in Chrome 156 (156.0.8078.129), a size container's children (`.page-heading`, `container-type: inline-size`) lose their boxes and stay gone when text inside it changes while a popover in the same `<fieldset>` is open and the popover then closes: the Overview title row vanished after Status Done. In the app, the pickers inside the fieldset failed 25 of 25 scripted runs and real Done clicks; outside it, none. A popover outside the fieldset, no fieldset, or no size container each avoid it. The five pickers now follow the fieldset in `index.html`; their triggers stay inside, so disabling the fieldset still keeps them closed, and a test over the rendered page (`tests/test_frontend.py`) holds the placement. Likely [Chromium issue 379030050](https://issues.chromium.org/issues/379030050) (a fieldset around a size container); its comments point to [CL 8888731](https://chromium-review.googlesource.com/c/chromium/src/+/8888731), merged 2 December at main position 1760757, which first ships in Chrome 161. Repro: `.local/reports/frontend/20261215-chrome-container-popover/flow.html` (open, then Done; it fails intermittently with real clicks). Once Chrome versions with the fix are the floor, check the repro there, move the pickers back inside the fieldset, remove the test and this item.
- [ ] **Mobile viewport units:** the 70/50/60/75vh caps keep `vh`; `dvh`/`svh` wait for real mobile Safari and Chrome checks with the address bar shown and hidden (advisory R1-F003).
- [ ] **Source-size follow-ups:** revisit the remaining table/popover CSS and reader/paging/lifecycle candidates when those areas change (C5–C7, J2–J14 and D2 in `.local/reports/frontend/20261117-size-survey/survey-report.md`).

## Acceptance gates

`Complete locally`, `Accepted`, `Deferred` and `NOT RUN` stay distinct; a written procedure or simulated environment is not a pass. [Acceptance procedures](ACCEPTANCE.md) define the checks.

### API and backend gates

| Gate | Status | Evidence or next action |
| --- | --- | --- |
| C8.1–C8.2c | Complete locally | Contract/native replay under the administrator and two impersonated readers; workload cardinality, observation, aggregate and history results; query remedies; resource and concurrency replay ([results](ACCEPTANCE.md#recorded-results)). Four-client acceptance does not establish sustained capacity. HTTP disconnect leaves SQL running until its timeout. Open (C8.2c.3): driver/server completion and cleanup after disconnect, cancellation and timeout under a reader identity and representative load. |
| C8.3 | Planned; identity unavailable | Actual Windows-reader API sign-in/HTTP, hidden/absent equivalence and network timings. Legacy reader replay or administrator impersonation does not substitute. |
| SQL changes at volume | NOT RUN | 100,000 executions (judged beyond expected use by the user, 14 November) and an office catalog for the November SQL changes; plan reuse across pooled connections over time, across sort changes on a cached batch, around the logging-level index and on real views with selective filters; the exact package filter and both opt-in estimate paths under reader identities at representative volume; naturally occurring duplicate `LOGGING_LEVEL` rows; parameter paging with scopes interleaved by ID or hundreds of parameters per execution; the server label on a renamed host or SQL Azure; the detail and History column sorts for a granted reader at 20,000 rows (parameters by name or type, overrides, executables, package calls; History continuations and ascending pages) and on the office catalog; the Parameters filter there and on a cold buffer cache. |
| R-08 remainder | NOT RUN | A login without SSISDB access, an office Windows reader serving the API, and the offline/restoring-after-connect race through the API. |
| `pyodbc` 5.5.0 (R-23) | Confirmed in the serving office runtime | CPython 3.14.10 x64, pip 26.3, pyodbc 5.5.0 and Microsoft ODBC Driver 17 (`SQL_DRIVER_VER` `17.10.0006`). The configured connection reached SQL Server `13.0.6500.1`. [Office follow-up](ACCEPTANCE.md#office-follow-up-11-december-2026). |
| OBS-02 | Partly unobserved | Native cleanup-failure observation; use the controlled procedure when the condition exists. |
| Reader SHOWPLAN | NOT RUN | The required permission is unavailable. Do not grant permissions merely to pass a check. |
| Real active / Scale Out | Incomplete | Observe representative live state; synthetic active responses and local static catalogs do not close this. |
| Transfer/render/network budgets | Open | In the office run the 50-row execution page's p95 was 166 ms (dashboard on the PC, SQL Server on another machine, loopback client). Individual 10 December loopback browser transfer sizes and times are recorded. The browser render and test-network budgets remain open. The extreme event response is 43,238,902 bytes at 200 rows. [Office results](ACCEPTANCE.md#office-browser-run-10-december-2026). |
| Hosting (B5c, HOST-01/02/03, OBS-03 host part) and production streams | Deferred | No deployment or production stream acceptance. |

### Browser gates

Office runs (user reports, 16 November – 7 December) covered Windows 10 22H2 and Windows 11 Enterprise 25H2, Chrome 158 and Edge 157–158, SQL Server 2022 and 2016 (works; support not required), Python 3.11 and 3.14. Observed: sensitive values redacted; one popover at a time and their shortcuts; Clipboard API Copy; the full screen walkthrough with keyboard shortcuts, the native calendar popup and 125% browser zoom; 150% Windows scaling; real tab switches; pause kept across reload and across Back from History and from execution detail; status 6 as Ended unexpectedly; a running execution; the office Python suite (577 tests, 32 skipped) under Python 3.14. The 10–11 December environment is in the [next office run](ACCEPTANCE.md#next-office-run).

| Check | Status | Still needed |
| --- | --- | --- |
| Hidden-tab return (VIS-01–03) | Office Chrome Live early/overdue returns, second visible window and Overview pause/manual refresh passed. Managed Edge passed delayed list and summary returns on both sides of completion and the delayed summary retry. In the office preview, Edge also passed early and overdue returns with live updates disabled, plus controlled denial and explicit recovery. Local trusted events passed the running-detail pause check. | Initial startup, remaining timer and `resync` ordering, and running details. |
| Cached-document return (CACHE-01) | Office Chrome confirmed a fresh Back with page one and Paused. Managed Edge preserved the selection and detail fragment across Back/Forward. Retained path NOT RUN. | `pageshow.persisted: true` followed by one reload at page one with the entry's pause. Chrome's office diagnostic reported `no-store` and `no-store-with-js-network-request`. |
| Corporate/cross-browser (BROWSER-01) | Managed Windows 11 Edge root-mount walkthrough, native calendar, responsive header and summary, keyboard navigation, scheduled-poll focus, Ended reload and controlled History recovery observed. The managed Edge loopback prefix, deep links and controlled denial passed. A naturally expired cursor recovered to page one. The office Windows 10 walkthrough and local browser checks also passed as recorded. | The open lifecycle and accessibility cases. Include Safari where used. |
| Running execution subcases | Native local R-01, estimates, the changed-row marker (O10, under reduced motion) and completion focus passed with one local `Probe.dtsx` run on 10 December ([summary](ACCEPTANCE.md#earlier-results)). N-01 controlled response passed. No execution in the observed office cohort was running on 10 December. | A running execution in the office (O10, R-01, the live estimate) and N-01's natural race. |
| Large range and reversed rows | Last 180 days passed on 27 local rows. A controlled reversed row rendered both timestamps and an unknown duration. | A large native Last 180 days cohort and a native reversed row. |
| Accessibility | Office high contrast, the managed Edge History status element's `role="status"` and keyboard focus through a poll, and local emulated reduced motion/forced colors checked. | Screen-reader status and progress announcements (N-10), and the keyboard use and screen-reader names of the sortable column headers. |
| Reader matrix | Incomplete | Managed Edge loaded populated events and parameters under the configured office administrator connection. Populated Overrides, policy and visibility changes, and real Windows readers remain open. [Office follow-up](ACCEPTANCE.md#office-follow-up-11-december-2026). |

## Completed work

| Phase | Delivered locally |
| --- | --- |
| 0–1 baseline and backend | Workflow/field inventory, app factory and configuration, owned query resources and timeouts, strict legacy inputs and safe errors, pinned runtime (CPython 3.14.10, pip 26.3), controlled SSIS fixture and Windows-reader legacy replay, correlated timing/error events. Backend checklist 25/30 full PASS. |
| 2 Stage C API | C1a–C7b: contract and OpenAPI, typed timestamps and BIGINT strings, creation-cohort cursor pages, 12 global sorts, navigation, summary, timeline, execution metadata, executable and child observations, events, parameters and overrides with redaction, history and estimates. |
| 3 first native screen | D1a–D3c.1: Vite build and prefix-safe assets, database-free shell, API client, selection and URL restore, server-sorted pages, in-place refresh with one polling owner. |
| 4 native workflows | P4.1a–P4.7c: execution detail and its sections, events, parameters, overrides, History, timeline and charts, the legacy inventory and supported bookmark mapping, local workflow integration. |
| Legacy replacement | G01 independent exact/LIKE History, G02 operational labels, G05 prefix-safe legacy links; legacy integration review accepted 27 October. |

Since 4 November:

| Work | Commits |
| --- | --- |
| Phase 5 live updates: the change detector (P5.1), the decision record, its revision and the loopback stream prototype (P5.2), the decisions on one leader tab per browser, budgets and anonymous frames, and the development-server delivery (P5.3a–f; each part accepted by Codex gpt-6.2-sol, `.local/reports/reviews/2026120[2-4]-p53*-sol/`) | `ecc5324`, `55a1908`, `aec4339`, `fcef650`, `5a0a6a3`, `eac3e6e`, `797bf81`, `3c04414` through `2b8b7fb` |
| Stream frames served by the page's read position, so an opening, join or return `resync` the read reflects costs no read ([results](ACCEPTANCE.md#earlier-results)) | `a64b694` |
| SQL performance pass: page-bounded event counts, detail event counts and cohort-wide warning/error sorts; plan reuse studied with no change ([summaries](ACCEPTANCE.md#earlier-results)) | `6488aa5`, `7bc957e`, `49959c5`; plan reuse `cdd5efc`, `af42a98` |
| Package filter, detail and running-row estimates | `d4ffa47` through `72e673a` |
| `RECOMPILE` narrowed, then the page-selection hints removed (the user's decision) | `a44ef35`, `6fd1b6f` |
| Reversed timings keep their rows (D4 option A) | `34bfe8e` |
| Deterministic calculated-sort logging lookup | `3648ad4` |
| First documentation compaction (D3 option A) | `4cf6211` |
| Baseline 2025 browser floor | `e73afa7`, `b463cb7`, `da6dd36`, `d2a1cf3` |
| Codex full review of 19 November, batches A–K (J left as is, R-14 deferred) | `dc55f2b` through `d6ad172`, `69d2d33` |
| Status 6 shown as Ended unexpectedly and counted with Failed | `f498ddd` |
| Status Done returns focus to the Status trigger after a Timeline click (F003; Codex accepted in round 2) | `f54062b` |
| Shared paging helper (D1/Q1) | `31f69fb` |
| History name suggestions and `GET /api/v1/packages` | `802b500` |
| Authored size reported only; packaged budget enforced (D6/Q3) | `ac854f0` |
| `/css-tidy` and `/local-tidy` skills | `5a96abf`, `14e6764` |
| Test review before alpha: a similarity scan of all 1,355 test bodies found no duplicated case; the 12 tests the children, events and executables routes repeated now share one base, and test names lost their review IDs (R-20, begun in `244861a`). Python 628 and Node 845 unchanged; five source mutations caught; Codex gpt-6.2-sol accepted with changes, applied (`.local/reports/reviews/20261211-test-tidy-sol/`), 11 December | — |
| Documentation compaction before alpha: closed acceptance records reduced to one line each (full text at `6197a34`), status paragraphs shortened | — |
| Upstream hosting and IDE files removed (the user's choice, 11 December): the Ubuntu 16.04/Python 3.6 container files and their compose test, the IIS `web.config`, `.codeclimate.yml` and the Visual Studio project; hosting will add its own. Unused legacy assets stay | — |
| Alpha, 0.7.0: the standalone repository `neverIand/ssis-dashboard-next` (the old fork archived), a native-first README with screenshots (retake them when the Overview changes visibly), the new icon (its dark tile not checked in a real tab strip), legacy pages frozen | `37b0af4`, `4ea577c`, `a83e12e` |
| Fixes from the 12 December full review, batches A–E and G–N; its decisions D1–D4 are applied in the architecture, installation and usage guides, except F ([next actions](#next-actions)). Batch D (rollback of a failed mount) did not sweep the Overview or the standalone History scope form for missing nodes, and leaves three faults that conforming browser APIs do not raise: a channel send that throws once the tab leads, an EventSource whose listener registration throws, and a HEAD fetch that throws instead of rejecting | `2550d45` through `8a7791a` |
| Table component fixes: held header presses, focus on moved rows, `aria-sort` and more listener rollback after a failed mount | `f444fa7` |
| Page moves keep the rows and column widths on view | `56694e8` |
| Sortable columns: every table sort control is in a column header and the Sort dropdowns are gone ([results](ACCEPTANCE.md#earlier-results)). The user's decisions (18 December): Events keep Time only, as no catalog index covers event name, source or message within an execution; orders without a column stay in the API and left the screens | `ea08e79`, `64e4074`, `a7bdda8`, `e1d268d`, `8954976`, `5ea581d` |
| `/version-bump` skill, with a GitHub release on the user's word; 0.7.1 published, 0.7.0 left as a tag | `975acef`, `1534afe` |
| UI smoke test of 0.7.1 and its fixes, released as 0.7.2; the user confirmed 0.7.2 on the local SSISDB on 21 December. Missing sort values and more than three folders were seen only on the synthetic preview, and different recorded results side by side in no browser check; 22 native tests cover the SQL order. Reports: `.local/reports/frontend/20261219-ui-smoke/`, `.local/reports/frontend/20261220-smoke-gaps/` | `4936778`, `0055c0e`, `b596df3` |
| Running steps read Running. The user's decisions (20 December): the four estimate SQL shapes stay, kept in agreement by the native oracles, unless the estimate rule changes (R-15/D2); a detail tab's order stays out of the URL; reviews read no `full-review-…` memory note before synthesis | `4a84dbf` |
| Parameters filter by scope and type with a Custom popover ([results](ACCEPTANCE.md#earlier-results)); Done applies during a read, History's Apply waits (the user, 21 December) | `d2c1d43` |
| Parameters pages convert only their own rows: one seek per page row instead of a scan with a permission check per parameter ([results](ACCEPTANCE.md#earlier-results)) | `13797be` |
| Full review batches D and E and decision D1: failed runs in the synthetic preview keep a duration that fits their times, three copies of the cursor-key check are one helper, and the contract states the accepted paging gap when retention removes a chosen row. Codex gpt-6.2-sol accepted in round 2 (`.local/reports/reviews/20261221-review-d-e-sol/`), 22 December | `617e8ea` |
| Dependency updates (full review, D2): click 8.5.1, PyYAML 6.0.5 (test tools; fixes CVE-2026-142207), Vite 8.4.5 with Rolldown 1.5.1, pip 26.3.1. The stylesheet is byte-identical and the scripts slightly smaller. Codex gpt-6.2-sol accepted with documentation changes, applied (`.local/reports/reviews/20261221-dependencies-sol/`), 22 December | — |
| Work before Phase 5: R-08 and Q7 (`c6cc559`), Q2 (`f2b4380`), code splitting (`42ace55`), load baseline, second documentation compaction | `539421d` through `d3b3d31` |

Styling, layout and office-feedback rounds are not indexed; they are in Git and in `718fb00:docs/PROGRESS.md`.

## Reviews

Reviews use Codex gpt-6.2-sol unless the user says otherwise (16 December).

Backend, frontend, UX and the 27 October legacy integration reviews are accepted; the full-project reviews of 9 and 10 November (both of `72e673a`, no P1 or P2) and the Codex review of 19 November are fixed except the items [waiting on the user](#waiting-on-the-user) and R-24 (previously declined). Reports: `.local/reports/reviews/20261109-full-review-claude-opus-5-5/`, `.local/reports/reviews/20261110-full-review-claude-fable-5-2/`. The full disposition table is in `718fb00:docs/PROGRESS.md`. Reviews follow [the review process](PROJECT_REVIEW.md).

The full-project review of 12 December (Codex gpt-6.3-astra at max effort, of `864b3aa`) found 15 findings: P1 0, P2 1, P3 11, P4 3; 13 NEW, 2 REGRESSION; 14 VERIFIED, 1 PLAUSIBLE; 5 of 20 hypotheses REFUTED; earlier reviews missed 10 of the 13 NEW mechanisms. Batches A–E and G–N are done and D1–D4 decided; F and the rest of B are under [next actions](#next-actions). Report: `.local/reports/reviews/20261212-full-review-gpt-6.3-astra/`.

The full-project review of 21 December (Claude Opus 5.6, of `5801d56`) found nine findings, all P4: 6 NEW, 3 REGRESSION; 8 VERIFIED, 1 PLAUSIBLE; 6 of 15 hypotheses REFUTED; the 12 December review missed the mechanisms of 4 of the 6 NEW findings and part of a fifth. Batches A (narrow layouts) and B (History test) are done, chosen by the user and accepted by Codex gpt-6.2-sol in round 1; C (documents) is done too, accepted in round 2 with wording changes, applied; D (preview data), E (cursor helpers), D1 (the paging gap accepted by the user) and D2 (dependency updates) followed on 22 December, each accepted. Report: `.local/reports/reviews/20261221-full-review-claude-opus-5-6/`.

## Documentation maintenance

While a task is open its entry may hold submilestones and open checks. When it completes, reduce it to a line in the [completed index](#completed-work), or drop it if it was styling or layout. Measurements and procedures belong in [acceptance](ACCEPTANCE.md); once a record's checks are closed or carried by the [next office run](ACCEPTANCE.md#next-office-run) or a [gate](#acceptance-gates), it becomes one line under [earlier results](ACCEPTANCE.md#earlier-results) with its full text left in Git; behaviour belongs in the contract, architecture or installation guide. Link to sections by heading rather than by task number. Record candidate/commit, native versus synthetic conditions, measurement limits and cleanup. Each frontend milestone records its authored and packaged size deltas. Private evidence stays in the ignored `.local/reports/` folders.
