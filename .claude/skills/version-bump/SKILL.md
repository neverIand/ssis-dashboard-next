---
name: version-bump
description: Release a new version of the dashboard. Set it in every place the code, contract and README state it, retake the README screenshots (Overview and Tree tab, light and dark), record it in PROGRESS and the roadmap, commit, tag the commit, and on the user's word push it and create the GitHub release. Only when the user asks to bump or release a version.
disable-model-invocation: true
---

# Version bump

One run releases one version, such as `/version-bump 0.7.2`. Follow `AGENTS.md` and `docs/installation.md#local-artifacts`. Keep one plan step per stage below. Use `.local/venv314/Scripts/python.exe -B` for Python and `npm_config_cache=.local/npm-cache` for npm.

The version is `X.Y.Z (stage)` in `dashboard/version.py`, for example `0.7.1 (alpha)`. The header shows it with a leading `v`, and `/api/v1/meta` returns it. The README carries `X.Y.Z` in its title only. Its Status section names the stage, so the opening paragraph has no version line. From 0.7.0 on, tags are annotated, with no `v` prefix (`0.7.1`), and their message is the full version (`0.7.1 (alpha)`). The older tags inherited from the original repository are lightweight; leave them as they are.

## 0. Start

- Require a clean tree on `dev-next` with the release's work committed, and no other `.active` run. Otherwise, ask the user whether to wait.
- The version comes from the user. If they named none, take the next patch number (`0.8.1` becomes `0.8.2`) without asking, and say so. Keep the current stage unless they name another.
- Refuse if the tag already exists (`git rev-parse -q --verify refs/tags/X.Y.Z`). The exception is publishing a version that was bumped and tagged earlier but not published. Then check that the tag is annotated, that it points to a commit on `dev-next`, and that `bump.py --check` passes at that commit. Run it in a throwaway worktree of the tag, after copying in the current `.claude/skills/version-bump/bump.py` and `tests/export_openapi_examples.py`, since an older tag may predate them. Also check that the version and stage in that commit's `dashboard/version.py` match the tag's message. That stage, not the current branch's, decides the release title and pre-release flag. Create the run dir and go straight to section 5, with the same approval for that version.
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

The README shows four pictures in `docs/images/`: `overview-light.png`, `overview-dark.png`, `tree-light.png` and `tree-dark.png`. They show the header's version and the current Overview and Tree tab, so every bump retakes them all.

- Build the packaged assets first, because the preview serves them: `npm --prefix web run build`.
- `node .claude/skills/version-bump/screenshots.mjs <run>/shots`. It starts `preview.py`, which binds a free loopback port and reports it, and drives headless Chrome over the DevTools Protocol with a fresh profile:
  - the preview shows a seeded synthetic Overview and the Tree tab of one synthetic execution (packages that call others, and a loop with a failed iteration), with a fictional catalog and server name; its `pyodbc` is a stub whose `connect` raises, so no route can reach a database;
  - the Overview is taken at 1280×800 and the Tree tab at 1280×980, so that its whole diagram fits, with scrollbars hidden and the colour scheme and reduced motion emulated;
  - every step has a deadline. On every exit path, Ctrl+C included, it starts nothing new, waits for anything still starting, and stops both process trees. It then checks that no Chrome process with the run's profile remains (rechecking after stopping any it finds) and that the preview's port refuses connections, and removes the profile. If any of that can't be confirmed, the run fails and says what remains, and Node exits even if a process would not stop.

  It fails if any of these goes wrong:
  - the header does not show `v` plus the new version;
  - within 15 seconds the Overview is not settled and complete: execution rows with the plain `Page N · M rows` status, the table, counts and refresh not busy, all five counts shown, and the timeline closed (a stale page, a failed or loading summary, or a running refresh all fail);
  - within 15 seconds the Tree tab is not settled and complete: exactly the 61 rows, steps and results that `preview.py` records, no note on partial data, nothing busy, the loop open with its dial at the failed iteration, and the whole diagram inside the picture;
  - a page overflows sideways;
  - a script, console or browser error occurs before all tabs are closed.

  The pictures are written only when all pass. `--cancel-after MS` simulates Ctrl+C, to test cancellation.
- **Look at all four images** (Read them) before copying them. Check that the header shows the version, the Overview and the Tree tab are the current design, and nothing real appears: no host, catalog, user or path from this machine or the real environment. Then copy them over `docs/images/`.
- If the data functions of the Overview or the Tree tab, or the screenshot frame, changed in a way the preview no longer covers, fix `preview.py` first and say so in the record.

## 3. Check

Run these:
- `bump.py --check`
- `npm --prefix web test`
- Python discovery: `-m unittest discover -s tests -t .`
- `.local/tools/check-docs.py`
- `git diff --check`

If any fail, fix them before committing.

## 4. Commit and tag

- Commit only the bump: the edited places, the PROGRESS and roadmap lines, any other current-version statements, and the four images. The message is `chore: bump to X.Y.Z for <what the release marks>`, with the commit trailer.
- No Codex review is needed for the bump itself. If this run changed `bump.py`, `screenshots.mjs` or `preview.py`, those changes go through the usual Sol review in a separate commit first.
- Tag that commit: `git tag -a X.Y.Z -m "X.Y.Z (stage)" <commit>`.
- Keep `<run>/.active` until section 5 is finished or the user defers publishing.

## 5. Publish (only on the user's word)

Every version gets a GitHub release (the user's rule, 19 December 2026). Pushing and creating the release publish it, so ask first, and act only on a clear yes for this version. Approval for an earlier version does not carry over.

- **Notes.** Write `<run>/release-notes.md` first. Look up the base only after the preflight's URL checks below:
  - a line saying what the release marks;
  - the commit subjects since the previous tag (`git log --no-merges --format='- %s' <previous tag>..X.Y.Z`, where the previous tag is `git describe --tags --abbrev=0 X.Y.Z^`);
  - a final line `Full changes: https://github.com/neverIand/ssis-dashboard-next/compare/<base>...X.Y.Z`. The base is the previous tag if `git ls-remote origin refs/tags/<previous tag>` finds it, otherwise its commit SHA (`git rev-list -n 1 <previous tag>`).

  Show the notes and ask one question that names everything: push `dev-next` and tag `X.Y.Z` to origin (`neverIand/ssis-dashboard-next`), and create the GitHub release "X.Y.Z (stage)", marked as a pre-release when the stage is alpha or beta.
- **Preflight, before any push:**
  - `git remote get-url --push --all origin` must print exactly one line, `https://github.com/neverIand/ssis-dashboard-next.git`. Git pushes to every push URL, so if there are other lines or a different URL, stop. `git ls-remote --get-url origin`, the URL that `ls-remote` reads, must be the same repository. Never push to the original repository, the `upstream` or `old-fork` remotes, or any URL.
  - The GitHub CLI is `C:\Program Files\GitHub CLI\gh.exe`. A shell opened before it was installed may not have it on PATH, so use the full path. `gh auth status --hostname github.com --active` must succeed. If it does not, ask the user to run `gh auth login` themselves, and push nothing until they have. Never handle a token.
- **Push**, each with an explicit source and destination and no other tags. Never use `--tags`, `--mirror` or `--force`.
  1. The branch: `git push --no-follow-tags origin refs/heads/dev-next:refs/heads/dev-next`.
  2. This tag: `git push --no-follow-tags origin refs/tags/X.Y.Z:refs/tags/X.Y.Z`.
  3. Confirm that `git ls-remote origin refs/heads/dev-next refs/tags/X.Y.Z` shows the local commit and tag object.

  If any step fails, stop, and report exactly what reached origin.
- **Release**, only after both pushes are confirmed:
  - Create the release with `gh release create X.Y.Z --repo github.com/neverIand/ssis-dashboard-next --verify-tag --title "X.Y.Z (stage)" --notes-file <run>/release-notes.md`. Add `--prerelease` for alpha and beta. `--verify-tag` refuses unless the pushed tag exists.
  - Confirm it with `gh release view X.Y.Z --repo github.com/neverIand/ssis-dashboard-next`.
- **After any failure,** check the state again before reporting: repeat the preflight's URL checks, then `git ls-remote origin` for the branch and the tag, and `gh release view` for the release. If the URLs cannot be verified, report the refs as unknown and give no retry command. Report each one as confirmed, absent or unknown. Give a command to retry only for a step that is confirmed absent; an unknown state is reported as unknown.
- If the user says not now, leave everything local, and say in the report which commands remain.
- Remove `<run>/.active`.

## 6. Report

Report:
- the commit and the tag;
- the places changed;
- what the screenshots show;
- the checks;
- what was published: the pushed branch and tag and the release URL, or that nothing was pushed.

If PROGRESS or memory ties work to this release (a smoke test, for example), raise it as the next step.
