---
name: test-tidy
description: Tidy and organise the project's tests (Python, native SQL and Node) without losing coverage. Survey duplicates, copied helpers, misnamed files and titles, tests that never run or assert nothing; the user picks batches; compare inventories before and after and test the changes with source mutations; Codex review; record. Only when the user asks to tidy, organise, consolidate or clean up tests.
disable-model-invocation: true
---

# Test tidy

One run = one pass over `tests/`, `tests/native/` and `web/tests/`: survey, the user's choice of batches, implementation, comparison and mutations, review, record. Follow `AGENTS.md` and `docs/installation.md#local-artifacts`. Keep one plan step per stage. Earlier passes: 24 November (`.local/reports/tests/20261124-test-consolidation/`, batch-named files moved by feature), 11 December (`86c450e`, a shared base for the detail routes) and 26 December (`.local/reports/tests/20261226-test-tidy/`, shared web set-up, a base for the sort tests).

A tidy changes how tests are arranged, not what they check. `<py>` below is `.local/venv314/Scripts/python.exe -B`.

## 0. Start

- Require a clean tree on `dev-next` and no other `.active` run. Otherwise ask whether to wait.
- Record `HEAD` as the baseline. Create `.local/tmp/test-tidy-<YYYYMMDD>-<NN>/` with `.active` (the run dir) and `.local/reports/tests/<YYYYMMDD>-test-tidy/` (the report dir).
- `npm --prefix web run build` first: some Node and Python tests read the built assets.
- `<py> .claude/skills/test-tidy/tidy.py inventory <run>/before.json` (about a minute; both suites side by side). It exits 1 when a test fails, a declared test does not run or two tests of a file share a name; stop and report that before anything moves.
- If a later batch may touch `tests/native/` or a helper it uses, take the baseline with `inventory --native` and compare it with a native inventory afterwards. Only against the disposable local SSISDB that `tests/native/README.md` describes: the tests insert into internal tables, and identity values stay used after the rollback.

## 1. Survey (read-only)

- `<py> .claude/skills/test-tidy/tidy.py survey <run>/survey-raw.md <run>/before.json` lists tests a later method of the same name hides, tests without a visible assertion, tests that did not run, batch or date file names, review IDs in titles, repeated titles, similar and identical bodies, helpers copied between files (same code, and same name with different code), unused fixture exports, and the longest and slowest tests. Its hits are candidates.
- Read each candidate and what it tests. The script cannot judge:
  - **Duplicates.** Two tests are duplicates only if they check the same behaviour of the same code. The same rule on two routes, readers or screens is two behaviours: share the code, keep both cases.
  - **Place.** A test belongs to the feature whose behaviour it asserts, not to the first module it imports. Events, History and the other sections are often tested through the detail screen and stay in their own file.
  - **Titles.** A title says what is checked and no more than its assertions show. Phase and gate names (C8.1, P5.3a) may stay; review IDs may not.
  - **Copied helpers.** One line repeated in many files (`flush`) is cheaper than an import. Share a helper when it is long or has to change in step. Same name with different code (how many turns `settle` waits, whether `click` moves focus) is often deliberate: read both before merging.
  - **Weak tests.** Assertions that cannot fail, source text checked instead of behaviour, and tests that need another test to have run.
- Long files and long tests are not a problem by themselves.
- Write `<report>/survey.md`: findings, then a table `Batch | Change | Tests touched | Cases lost | Check`. Keep separate batches for moves and renames, shared code, new or stronger tests, and removals. List each proposed removal with the test that already covers it.
- If nothing is worth a change, say so and stop.

## 2. Ask

Present the batches and ask which to do (default: moves, renames and shared code). Removing a case or loosening an assertion always needs the user's explicit choice. Quote the answer in the record. Do nothing else until they answer.

## 3. Implement

- One kind of change at a time: moves first, with test bodies and helpers unchanged, then shared code. A move and an edit in one step cannot be checked.
- A moved test brings the helpers it used. If the destination has a helper of the same name with other code, rename the moved one; do not switch to the local one.
- Fixtures that a test changes (a `const` array it shifts, a counter, a shared DOM) stay separate for each file that had its own, or are built anew for each test. Two equal constants merged into one can empty another test's loop.
- Shared code takes its differences as named attributes or arguments. A shared base must not run on its own, and each user of it keeps its own expected values.
- Keep each case's isolation: `t.after` clean-up, mock timers, `globalThis` mocks, and the rolled-back savepoints of the native tests.
- Do not change application code. If a test shows a bug, report it and leave the fix to its own task.
- A renamed file needs its mentions updated: `git grep` the old name in tracked files. Scripts and records under `.local/` keep old names; they describe their own commit.

## 4. Compare and mutate

1. `<py> .claude/skills/test-tidy/tidy.py inventory <run>/after.json`, then `tidy.py compare <run>/before.json <run>/after.json`. Do this after each batch, against that batch's own start. It matches every test by title, code and the helpers it is seen to reach, in whichever test file they live, and its result with its subtests by name. It also lists every changed line outside the tests: fixtures, class attributes, hooks, imports, SQL, JSON and scripts a test starts. It cannot follow all of these to the tests that use them, so read each one and say which tests it affects. A loop's title is part of its code, so renaming one shows as `REMOVED` and `ADDED`; so does a shared base, once per test it replaces. It exits 0 only when nothing differs, so a tidy always exits 1. Explain every line it prints in the report; `REMOVED`, `CODE CHANGED` and `HELPER CHANGED` each need a reason the user agreed to. An unchanged fingerprint does not clear a moved test: it may read `__file__`, or fill or change an array, a counter or a DOM that the tests of its old or new file share. `<test>` in the lines outside the tests marks where a test stands: one that moved across a set-up statement shows there. `inventory` prints tests that ran without a declaration it can see (a named callback, a helper that registers tests); account for each.
2. Source mutations, for every test that moved or whose code, helper or fixture changed, for the tests that share file-level state with a moved or reordered one, in the file it left as well as in the file it joined, and for every removal, one for each behaviour or parameter it covers (ascending and descending are two): in a scratch copy, break the behaviour the test protects and confirm that it fails after the change, as it did before. For a removal, the test named as covering it must fail. Run the untouched copy first as a control: a copy without `node_modules` or the built assets fails for the wrong reason. Bound every step with a time limit, since a mutant can loop.
3. If `tests/native/` or a helper it uses changed, run those modules on that disposable local SSISDB, one module at a time, with `SSIS_DASHBOARD_NATIVE_TEST_CONFIG` set for that command only, since their transactions lock the same rows. `inventory --native` takes all of them (about 10 minutes). Use the same configuration before and after. A native skip is NOT RUN.
4. `npm --prefix web test`, Python discovery without `SSIS_DASHBOARD_NATIVE_TEST_CONFIG`, `git diff --check`, `.local/tools/check-docs.py`.

## 5. Review

Codex reviews; Claude implements. Write `.local/reports/reviews/<YYYYMMDD>-test-tidy-sol/brief-<n>.md` and run `.local/tools/codex-sol.sh read-only <brief> <last.md> <log>` in the background (`.local/venv314/Scripts` on `PATH`; check the log header for `gpt-6.2-sol` and `max`). Give the baseline, the chosen batches with the user's words, the comparison output, the mutations and what was not run. Ask above all: does each shared or moved test still assert exactly what each earlier copy did, is any case now vacuous, and does each title match its assertions? Fix the findings you accept, rerun the checks they affect and get an accepting review. At most five rounds, then ask the user.

## 6. Record and finish

- Put the receipt in the commit message: batches and the user's words, test counts before and after, mutations, review rounds and what was not run. While the run is open it has a `docs/PROGRESS.md` entry; once committed, reduce it to a line in the completed index.
- Copy `survey.md`, the comparison output and the mutation list to the report dir. Remove `.active` once no process of the run is left, also when the run stops early.
- Commit accepted work on `dev-next` as the user's standing rule allows; never push without their word.

After changing `tidy.py`, `extract.mjs` or `reporter.mjs`, run `<py> .claude/skills/test-tidy/selftest.py`: it plants known problems in a temporary folder and checks that the survey, the inventory and the comparison report them.
