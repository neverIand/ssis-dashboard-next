# Native SQL regression tests

These opt-in tests execute the checked-in execution-page SQL on SQL Server using
connection-local synthetic sources. They check complete typed rows against an
independent full-result query: all 12 sorts and both directions, cursor ties and
NULL tails, selective/empty cohorts, retention, 100-ns timings, long durations,
wide Unicode names and same-name user/system parameters. `test_legacy_queries.py`
runs the legacy overview list, daily statistics and package history the same
way, including same-name parameters, NULL event counts, created dates at the
extreme UTC offsets and sub-second runs. `test_child_queries.py` pages the
child-observation SQL in all six orders and both directions and compares every row with
an independent Python pairing, including distant, ambiguous, time-reversed and
unidentified neighbors. `test_history_queries.py` pages the package-history SQL in several
status scopes and both directions and compares every estimate with the five
latest prior visible successes, including ties on the sampling floor.
`test_history_parity.py` runs the exact and pattern History statements, and each one's fence and page, over one
catalog of boundary fixtures (letter-case spellings and trailing spaces in one field at a time, LIKE metacharacters
and `~` with one-field lookalikes, the longest exact names and 512-unit patterns, wide Unicode, every status in every
bind position, tied end times at the sampling cutoff, IDs above the `int` range, timestamps down to one tick, ignored event and logging rows) and compares whole rows: each
fence equals the highest ID its page selects (the exact form's IDs equal plain `=` over the fixture) and keeps a later matching run out of both directions; a literal pattern
returns the exact rows except names with other trailing spaces; projected source columns equal the fixture's; every wildcard row equals the exact form's row for the
same execution, estimate included, and wildcard IDs, walked both ways at their fence, match a plain LIKE over the
fixture.
`test_navigation_queries.py` pages the package-list SQL (History suggestions) in both sorts and directions at
several page sizes and compares each chain with an independent query under the catalog collation, including
case and trailing-space ties, wide names, same-named projects in other folders and the ID fence.
`test_event_queries.py` pages the event SQL within a step's path and compares it with an independent selection:
the errors of the step, of what it holds and of its iterations, against longer names, other case and spaces at
the end, in every order and with a search.
`test_package_queries.py` runs the three statements of the packages view, both forms in which they read the view,
and compares rows, counts, every order, latest runs, typical durations and first errors with a grouping in Python.
`test_change_queries.py` runs the P5.1 detector seed and poll SQL over a
connection-local catalog and checks that a replica built from the emitted events
equals the source after inserts, late lower IDs, status transitions, deletions
and bursts. `test_resource_lifecycle.py` observes a real one-second driver timeout on a
five-second connection-local wait, the query cleanup report and successful
readiness recovery on a fresh connection. Explicit driver cancellation,
server-request observations, HTTP disconnects and bounded concurrency remain
separate C8.2c measurements in API validation.

Use an existing private dashboard configuration with a SQL Server connection.
The temporary-source suites do not change SSISDB objects, data or permissions.
`test_value_queries.py` instead requires a disposable local SSISDB with a
completed visible execution and permission to insert into
`internal.execution_parameter_values`. Inside a savepoint it inserts increasing
identity IDs with alternating project/package scopes, pages the checked-in
public-view SQL with limits 2 and 3, and verifies ordering, exact membership and
the ID fence against later inserts. It rolls back all inserted rows and verifies
the original membership; identity allocations remain consumed. An unsupported
internal schema or denied insert fails the test rather than silently replacing
this with a temporary-source check. No permissions or identity seeds are changed.
The tests require only the project's normal test dependencies and the configured
ODBC driver.

Run the preflight first. It needs no elevation and stops with the reason when the
local instance is stopped or SSISDB does not answer; without it every test waits for
its login timeout (about five seconds) and reports only `08001`. It never starts the service.

```powershell
$env:SSIS_DASHBOARD_NATIVE_TEST_CONFIG = (Resolve-Path .local/backend-validation/dashboard.cfg).Path
python -m tests.native.preflight
if ($LASTEXITCODE -eq 0) { python -m unittest tests.native.test_execution_queries }
Remove-Item Env:SSIS_DASHBOARD_NATIVE_TEST_CONFIG
```

Without the environment variable these tests skip during normal discovery.
Temporary-source correctness does not validate public-view permissions, catalog
performance or independent reader sign-in. Those remain separate native catalog
checks in [API workloads](../../docs/ACCEPTANCE.md#workload-protocol).
