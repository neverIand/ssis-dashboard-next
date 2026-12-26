# Legacy reference

The retained legacy pages, how the native screens replace them, and the legacy bookmark mapping. From alpha (0.7.0, 15 December 2026) the legacy pages receive no further updates; they stay at `/` until the cutover. Release notes and container commands at the end describe historical upstream releases; use [installation](installation.md) for `dev-next`. The upstream Ubuntu 16.04/Python 3.6 container recipe never supported the current runtime pins; it was removed from this checkout on 11 December 2026 (`6197a34`). The full parity inventory and its replay cases (BM-01–10, WF-01–07) are at `718fb00:docs/FRONTEND_PARITY.md`.

## Native replacement

`P` is the application's mount prefix (empty or, for example, `/ops/monitor`); `F`, `J`, `S`, `K` and `I` stand for validated folder, project, status, package and execution ID.

| Legacy route | Native destination |
| --- | --- |
| L01 `/` | `/app/`, default creation window, page one |
| L02 `/folder/F` | `/app/?folder=F` (an `all` folder is omitted) |
| L03 `/folder/F/project/J` | `/app/?folder=F&project=J`; each `all` sentinel is omitted independently (project-only scope when folder is `all`) |
| L04 `/folder/F/project/J/status/S` | L03 plus numeric `status` (omitted for `all`) |
| L05 `/execution/I` | `/app/executions/I` (Events/Errors by default for a failed execution when events and the errors kind are available, otherwise Executables) |
| L06 `/execution/I/events/S` | `/app/executions/I#events` for `all`, else `#events/S` (an event kind, not a status) |
| L07 `/execution/I/values` | `/app/executions/I#parameters`; Overrides is its own tab |
| L08 `/history/F/project/J/status/S/package/K` | `/app/history?match=like&folder=F&project=J&package=K&status=2,7`; `all` and `*` become `%`; the ignored legacy status segment never becomes a filter |

Native overview links open native detail; the **Legacy** link in the header stays available and opens the same execution from an execution page, and representable legacy pages offer Open in new dashboard. Start/stop/rerun, SQL Agent and a reconstructed child-execution tree have no native equivalent and are outside the read-only scope.

Intentional differences that affect comparisons:

| ID | Legacy | Native |
| --- | --- | --- |
| D01 time and cohort | List uses a lower `created_time` bound and a TOP count; status cards use `start_time`; no exclusive upper bound | `created >= from AND created < to`; cards share the list's window but ignore the selected status; the timeline buckets the selected statuses' creation cohort |
| D02 names | `all` and `*` mean `%`; SQL LIKE interprets `%`, `_` and brackets; NVARCHAR(100) variables | Exact names in the overview (128/128/260 UTF-16 units) and explicit exact or LIKE History (patterns up to 512); no trimming, case folding or repeated decoding |
| D03 limits and order | TOP `EXECUTION_COUNT` (normally 1,000) and client paging; History TOP 50 | Bounded server pages with typed sorts and unique ties (default 50, maximum 200); no unbounded All, page-number jump or total-page count |
| D04 History scope | Always statuses 2/7, pattern scope, no creation window | Native History requests every known status (converted bookmarks keep 2/7); Failed selects 4 and 6 (Ended unexpectedly); the API default stays 2/7 |
| D05 prediction | Rolling mean of the current and five preceding rows replaces running values and gives a percentage | Up to five prior visible successes ending by the row's start; actual and estimated values stay separate; no percentage |
| D06 sensitive data | Legacy SQL-identity access and display | Events and values are opt-in capabilities; sensitive values always NULL; no automatic legacy fallback |
| D07 coverage | A matching later end is picked; empty tables are often omitted | Incomplete, unknown and not-recorded coverage is shown; success is never inferred from start/end pairs |

Fields the legacy overview showed but the native table does not (end time, environment, project version, logging) are in each execution's summary; per-run environment and version in History are reached through each ID.

## Bookmark mapping

Implemented in `dashboard/legacy_navigation.py`, after browser isolation and before legacy handlers and SQL.

1. **Opt in.** A legacy GET/HEAD path without a `native` marker keeps its legacy response. A single `native=1` returns a temporary 302 with a local `Location` and `Cache-Control: no-store`. No cookie, preference or default-route redirect.
2. **Strict input.** Path conversion accepts only `native=1`; the query aliases also accept their selectors. Duplicates, unknown or empty keys and values, malformed encoding and NUL get a safe 400 before SQL; unmatched paths stay 404.
3. **Conservative names.** Selectors decode once. Overview conversion: lowercase `all` omits the scope; other names must be nonempty, at most 100 UTF-16 units, without LIKE metacharacters, controls, U+FFFD, trailing space or dot segments (paths also exclude `/` and `\`, which the query aliases allow). History conversion keeps LIKE `%`, `_`, brackets and `*` (as `%`), with `all` as `%` and status scope 2/7.
4. **Fixed vocabularies.** Statuses: `all` → none, `created=1`, `running=2`, `cancelled=3`, `failed=4`, `pending=5`, `halted=6`, `succeeded=7`, `stopping=8`, `completed=9`. Event kinds: `all`, `errors`, `warnings`, `duplicate-warnings`, `memory-warnings`.
5. **Exact IDs.** `1..9223372036854775807`, serialized as canonical decimal (`00042` → `42`) without a JavaScript Number; zero or overflow is 400. A valid ID does not prove visibility.
6. **Prefix-safe destinations** built with Flask URL generation, emitting only the applicable folder, project and status, never absolute dates from a client clock. Example under `/ops/monitor`: `/folder/Finance/project/Load/status/failed?native=1` → `/ops/monitor/app/?folder=Finance&project=Load&status=4`.
7. **No invented return state:** a converted detail link has no `overview` parameter; no cursors, rows, search text or values enter the URL.
8. **Unsupported conversion** (unrepresentable patterns, ambiguous names) gets a database-free 409 whose Open legacy page link preserves the original path or rebuilds the query alias.
9. **Native policy after arrival:** the native page revalidates settings, visibility and the requested tab; a disabled capability keeps its tab disabled and loads the allowed default. Never fall back to legacy automatically.

Names containing `/` or `\` use the strict `/legacy/overview?folder=F&project=J&status=S` and `/legacy/history?folder=F&project=J&status=S&package=K` aliases, which decode once and keep legacy LIKE and status behaviour. All authored legacy links and assets use the mount.

Remaining replacement work is environment acceptance only (enabled resources, readers, browsers, workload; [gates](PROGRESS.md#acceptance-gates)); a redirect guarantees a supported destination, not equal historical row sets.

## Legacy platforms

The legacy dashboard (the pages at `/`) was built for these environments. This list is historical: the current requirements are in [installation](installation.md#requirements).

* SQL Server 2012
* SQL Server 2014
* SQL Server 2016
* SQL Server 2017
* SSIS on Azure Data Factory V2 (https://docs.microsoft.com/en-us/azure/data-factory/)

It was built with:

* Python 3.6: https://www.python.org/
* Flask 0.12.2: https://pypi.org/project/Flask/0.12.2/
* PyODBC 4.0.17: https://github.com/mkleehammer/pyodbc
* SB Admin 2 Template: http://startbootstrap.com/template-overviews/sb-admin-2/

The original project was built in Visual Studio 2017, which is why the repository has `runserver.py` (its Visual Studio project files were removed on 11 December 2026), and later also in Visual Studio Code.

![Legacy dashboard screenshot](https://cloud.githubusercontent.com/assets/2612362/4003128/76e6869e-2973-11e4-9629-2bf45acd1141.png)

## Release notes

### v 0.6.7 Beta

* Fixed sql scripts so that they works well with ODBC drivers (both on linux and windows)
* Added support for Docker
* Reorganized documentation

### v 0.6.6 Beta

* Improved configuration management. Now confguration is read from config.cfg, which is NOT included in the GitHub repository. This is a step need to make easier to download updted version directly from GitHub.
* Added support for Google Analytics

### v 0.6.5 Beta

* Moved to Roboto font for better readability
* Navigation menu correctly sort items (Issue #19)
* Started using pylint to have cleaner code

### v 0.6.4 Beta

* Updated to Python 3
* Dropped usage of MetisMenu in favor of SmartMenus
* Added package execution chart
* Moved the package execution details in a dedicated page
* Added the ability to display all events
* Added a page to show parameters execution values and parameter overrides
* Code cleanup and refactored

### v 0.6.3 Beta

* Added first support to show/hide navigation panel
* Included Environment informations in package list (Issue #5)
* Upgraded to Font Awesome v 4.5.0
* Upgraded to Bootstrap 3.3.6
* Added refresh page button

### v 0.6.1 Beta

* Updated Morris.js to v 0.5.1
* Updated MetisMenu to v 1.1.1
* Added information on "Child" Packages
* Added more detail to the "Package Execution History" page. Also added an estimated end time / elapsed time for running packages, using a moving average of 7 steps.
* Added navigation sidebar in the main page that shows available folders and projects
* Added support for folders and project filtering
* Changed configuration file in order to comply with Python/Flask standards
* Cleaned Up code in order to follow Python best pratices (still a lot to do :))

### v 0.5.2 Beta

Added support for "\*" wildcard in project names. Now you can filter a specific project name using an url like:
```
http://<yourserver>/project/MyPro*
```
Added initial support for Package Execution History. Just click on a package name and you'll see its latest 15 executions

### v 0.4 Beta

First public release

## Legacy Docker

These commands refer to the published `yorek/ssis-dashboard` image and do not validate the current checkout.

Download and install Docker (Community Edition is enough):

[Docker](http://www.docker.com)

Once Docker is running, pull the docker image:

```
docker pull yorek/ssis-dashboard
```

### Create configuration file
After image is downloaded, create a `config.cfg` configuration file just by copying and pasting the `config.py` file. Remove all the options you don't want to change. Make sure that you use an ODBC driver that is actually loaded on the docker image. You can get a list of available ODBC drivers via running the container and querying pyodbc directly:

```
docker run -it yorek/ssis-dashboard python3
```

and once you are into the container:

```
import pyodbc
pyodbc.drivers()
exit()
```

the result will be something like:

```
['ODBC Driver 13 for SQL Server']
```

That's the driver you want to use in your connection string to connect to SQL Server or Azure SQL, for example:

```
DRIVER={ODBC Driver 13 for SQL Server};SERVER=localhost;DATABASE=SSISDB;UID=;PWD=
```

### Run dashboard
You can now run it using the following options

```
docker run -d -p 127.0.0.1:5000:5000 --name ssis-dashboard -e DASHBOARD_CONFIG=config.cfg -v <path-of-created-config.cfg>:/usr/src/app/dashboard/config.cfg yorek/ssis-dashboard
```

Once the container is running you can connect to the dashboard via the following url:

```
http://localhost:5000/
```
