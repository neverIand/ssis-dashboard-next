<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/icon-dark.svg"><img src="web/src/favicon.svg" alt="" width="160" height="160"></picture></p>

SSIS Dashboard Next 0.8.0
=========================

A web dashboard and a read-only REST API for monitoring SQL Server Integration Services (SSIS) package executions in the SSIS catalog (SSISDB).

It continues the original [SSIS Dashboard](https://github.com/yorek/ssis-dashboard) by Davide Mauri, whose code and history it keeps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img src="docs/images/overview-light.png" alt="Overview page with sample executions">
</picture>

## Features

* **Overview** (`/app/`): executions filtered by folder, project, package, status and creation time, with summary counts, sortable pages, a timeline and automatic refresh.
* **Execution detail**: executables, package calls, events with search, parameters and overrides, and the same package's other runs. Events, parameters and overrides are off until [enabled](docs/installation.md#configure); override values need a separate setting, and values SSIS marks sensitive are always redacted.
* **Execution tree**: the packages and steps of an execution as a diagram, with each iteration of a loop; a local `.dtsx` file can be opened as a diagram in the browser.
* **Package history**: runs of a package by exact name or pattern, with duration estimates and a duration chart.
* **Live updates**: optional, on the local development server; pages otherwise refresh by polling.
* **REST API** (`/api/v1/`): read-only, typed and paged; see the [API contract](docs/API_CONTRACT.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/tree-dark.png">
  <img src="docs/images/tree-light.png" alt="Tree tab of a sample execution with a failed iteration in a loop">
</picture>

[Using the dashboard](docs/usage.md) describes the screens.

## Status

Alpha. The dashboard is checked against a local SQL Server 2022 catalog; a SQL Server 2016 catalog in a real working environment was last checked on 10–11 December 2026, before the review fixes and interface changes in 0.7.0. Checks with restricted catalog readers and hosting (service, identity, proxy, HTTPS) are still open. See the [roadmap](docs/roadmap.md) and [progress](docs/PROGRESS.md). The original dashboard is still served at `/` and links to the native dashboard, but it receives no further updates.

## Requirements

* SQL Server 2016 or later (the minimum engine version for the native queries) with the SSIS catalog (SSISDB)
* Standard CPython 3.14.10 or a later 3.14 maintenance release, and a SQL Server ODBC driver of the same architecture
* Node 22.12.0 or a later 22.x release with npm 10, only to build the browser assets (`npm ci` enforces this range)
* A current browser: Chrome or Edge 143, Firefox 146, Safari 26.2 or later

Validated and observed versions, and the other details, are in [installation](docs/installation.md#requirements).

## Quick start

From the repository root in PowerShell, with Python 3.14 selected by its path. The example assumes `.venv` does not exist; for an existing environment, remove it first or use the same new path in both the creation and activation commands:

```powershell
& 'C:\Path\To\Python314\python.exe' -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
npm --prefix web ci
npm --prefix web run build
```

Put the SSISDB connection in a `config.cfg` file in the repository root ([configure](docs/installation.md#configure)), then run:

```powershell
python runserver.py
```

Open http://127.0.0.1:5000/app/. The original dashboard stays at http://127.0.0.1:5000/.

## Documentation

* [Installation](docs/installation.md): requirements, environment, configuration, build, run and tests
* [Using the dashboard](docs/usage.md)
* [Documentation index](docs/README.md)
* [Roadmap](docs/roadmap.md) and [progress](docs/PROGRESS.md)
* [API contract](docs/API_CONTRACT.md) and [OpenAPI](docs/openapi.yaml)
* [Legacy reference](docs/legacy.md): the original pages, bookmark mapping and release notes

## License

[Apache License 2.0](LICENSE).
