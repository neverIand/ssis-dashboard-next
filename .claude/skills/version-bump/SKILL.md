---
name: version-bump
description: Release a new version of the dashboard. Set it in every place the code, contract and README state it, retake the README Overview screenshots (light and dark), record it in PROGRESS and the roadmap, commit, and tag the commit locally. Only when the user asks to bump or release a version.
disable-model-invocation: true
---

# Version bump

One run releases one version, such as `/version-bump 0.7.2`. Follow `AGENTS.md` and `docs/installation.md#local-artifacts`. Keep one plan step per stage below. Use `.local/venv314/Scripts/python.exe -B` for Python and `npm_config_cache=.local/npm-cache` for npm.

The version is `X.Y.Z (stage)` in `dashboard/version.py`, for example `0.7.1 (alpha)`. The header shows it with a leading `v`, and `/api/v1/meta` returns it. The README carries `X.Y.Z` in its title only. Its Status section names the stage, so the opening paragraph has no version line. From 0.7.0 on, tags are annotated, with no `v` prefix (`0.7.1`), and their message is the full version (`0.7.1 (alpha)`). The older tags inherited from the original repository are lightweight; leave them as they are.

## 0. Start

- Require a clean tree on `dev-next` with the release's work committed, and no other `.active` run. Otherwise, ask the user whether to wait.
- The version comes from the user. If they named none, propose the next patch number (or the next minor number for a new phase) and ask. Keep the current stage unless they name another.
- Refuse if the tag already exists (`git rev-parse -q --verify refs/tags/X.Y.Z`).
- Create `.local/tmp/version-bump-<YYYYMMDD>-<NN>/` and put `.active` in it (the run dir).

## 1. Set the version

- `python -B .claude/skills/version-bump/bump.py X.Y.Z [--stage S]`. It edits these places:
  - `dashboard/version.py`
  - the OpenAPI `/meta` example in `docs/openapi.yaml`
  - its generated copy, `web/tests/openapi-examples.json`, built in memory by the exporter's own `render` (`tests/export_openapi_examples.py`)
  - `web/tests/fixtures.js`
  - the README title and its underline

  Each place must state the version exactly once, as the value itself, and all must agree. Another mention of the key in any form also counts: a comment, other quoting, a second or annotated assignment. The effective values are checked too: `APP_VERSION` through Python's syntax tree, the YAML by parsing it, and the fixture's `metadata().app_version` by evaluating the module in Node. The generated JSON must match what the exporter writes. Before writing anything, `bump.py` refuses:
  - a version that is not higher;
  - invalid input (only ASCII digits without leading zeros, a lower-case stage, at most 64 characters);
  - places that disagree;
  - uncommitted changes in any of these files.

  It prepares every new file in memory first, writes each through a temporary file it creates itself, and a failed write restores the files already written and removes its temporary files. If recovery fails or a run is interrupted anyway, `git restore` those five files (they were clean when it started), and delete any untracked `.<name>.bump-*` file next to them after checking `git status`. `--check` only compares the places.
- Then update the prose by hand:
  - the **Release** row in `docs/PROGRESS.md`: the version, the date, what it marks, and that it is the user's word;
  - the current phase row in `docs/roadmap.md#delivery-phases`.
- **If the stage changes** (alpha to beta, for example), also update the README Status section and every statement about the current stage in `docs/roadmap.md`, `docs/PROGRESS.md` and `docs/usage.md`. Find them with `git grep -n -i "<old stage>"`; searching for the old number misses them.
- Read `git grep -n "<old X.Y.Z>"` and update any statement about the *current* version. Leave history as written: the version a phase was entered at, results recorded under an older version, legacy notes and changelog-like lines.

## 2. Retake the README screenshots

The README shows `docs/images/overview-light.png` and `overview-dark.png`. They show the header's version and the current Overview, so every bump retakes them.

- Build the packaged assets first, because the preview serves them: `npm --prefix web run build`.
- `node .claude/skills/version-bump/screenshots.mjs <run>/shots`. It starts `preview.py`, which binds a free loopback port and reports it, and drives headless Chrome over the DevTools Protocol with a fresh profile:
  - the preview shows a seeded synthetic Overview, with a fictional catalog and server name; its `pyodbc` is a stub whose `connect` raises, so no route can reach a database;
  - each picture is 1280×800, with scrollbars hidden and the colour scheme and reduced motion emulated;
  - every step has a deadline. On every exit path, Ctrl+C included, it starts nothing new, waits for anything still starting, and stops both process trees. It then checks that no Chrome process with the run's profile remains (rechecking after stopping any it finds) and that the preview's port refuses connections, and removes the profile. If any of that can't be confirmed, the run fails and says what remains, and Node exits even if a process would not stop.

  It fails if any of these goes wrong:
  - the header does not show `v` plus the new version;
  - within 15 seconds the Overview is not settled and complete: execution rows with the plain `Page N · M rows` status, the table, counts and refresh not busy, all five counts shown, and the timeline closed (a stale page, a failed or loading summary, or a running refresh all fail);
  - the page overflows sideways;
  - a script, console or browser error occurs before both tabs are closed.

  The pictures are written only when both pass. `--cancel-after MS` simulates Ctrl+C, to test cancellation.
- **Look at both images** (Read them) before copying them. Check that the header shows the version, the Overview is the current design, and nothing real appears: no host, catalog, user or path from this machine or the office. Then copy them over `docs/images/`.
- If the Overview's data functions or the screenshot frame changed in a way the preview no longer covers, fix `preview.py` first and say so in the record.

## 3. Check

Run these:
- `bump.py --check`
- `npm --prefix web test`
- Python discovery: `-m unittest discover -s tests -t .`
- `.local/tools/check-docs.py`
- `git diff --check`

If any fail, fix them before committing.

## 4. Commit and tag

- Commit only the bump: the edited places, the PROGRESS and roadmap lines, any other current-version statements, and the two images. The message is `Bump to X.Y.Z for <what the release marks>`, with the commit trailer.
- No Codex review is needed for the bump itself. If this run changed `bump.py`, `screenshots.mjs` or `preview.py`, those changes go through the usual Sol review in a separate commit first.
- Tag that commit: `git tag -a X.Y.Z -m "X.Y.Z (stage)" <commit>`.
- **Push nothing.** Pushing the branch or the tag publishes the release, so it waits for the user's word. Push only to `origin` (`neverIand/ssis-dashboard-next`), after verifying the resolved destination, and only the named tag (`git push origin refs/tags/X.Y.Z`), never `--tags`. Never push to the original repository or the `upstream` remote, in any form.
- Remove `<run>/.active`.

## 5. Report

Report:
- the commit and the tag;
- the places changed;
- what the screenshots show;
- the checks;
- that nothing was pushed.

If PROGRESS or memory ties work to this release (a smoke test, for example), raise it as the next step.
