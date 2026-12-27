---
name: css-tidy
description: Tidy web/src/styles.css and web/src/tree.css without visible change, following the 26 November CSS pass (`a67644f`). Survey, user picks batches, parsed-rule tests, browser computed-style A/B, Codex review, record. Only when the user asks to tidy, reorganise or clean up the CSS.
disable-model-invocation: true
---

# CSS tidy

One run = one pass over the two stylesheets, `web/src/styles.css` (every page) and `web/src/tree.css` (loaded with the views of the Tree tab, after the first): survey, the user's choice of batches, implementation, proof that nothing visible changed, review, record. Follow `AGENTS.md`, `docs/installation.md#local-artifacts` and the [stylesheet procedure](../../../docs/ACCEPTANCE.md#computed-style-comparison). Keep one plan step per stage below.

## 0. Start

- Require a clean tree on `dev-next` and no other `.active` run. Otherwise ask whether to wait.
- Record `HEAD` as the baseline. Create `.local/tmp/css-tidy-<YYYYMMDD>-<NN>/` with `.active` (the run dir) and `.local/reports/frontend/<YYYYMMDD>-css-tidy/` (the report dir).
- Build the baseline now, before any edit, and keep its two sheets: `npm --prefix web run build`, then copy the `dashboard/static/app/assets/styles-*.css` that has `.tree-row` to `<run>/before-tree.css` and the other to `<run>/before.css`. Use `npm_config_cache=.local/npm-cache` and `.local/venv314/Scripts/python.exe`.
- Read `git log -- web/src/styles.css web/src/tree.css` from the 26 November pass (`a67644f`) on, including the commit messages, so the survey knows what was already decided.

## 1. Survey (read-only)

- `node .claude/skills/css-tidy/survey.mjs > <run>/survey-raw.md`. It reuses the tests' parsed-rule helper and lists overridden declarations, selectors repeated in one context, identical multi-declaration blocks, repeated media blocks, min-/max- media syntax, literals equal to a token, colour literals, numbers without a leading zero, status colours outside `--sd-tone`, class/data names no source or template mentions, and tests that read the sheet as text. Its hits are candidates; a group rule plus a specific rule is normal.
- Then read both sheets in full for what the script cannot judge:
  - Area order. Tokens and the status mapping, base elements, header, controls and filters, overview, shared tables, detail sections, History, charts, then one block per breakpoint at the end. Rules appended per batch belong back in their area.
  - The sheet. A rule or token that only the views of the Tree tab use belongs in `tree.css`; one that another page or tab uses, or that the page needs before those views load (`.tree-canvas`, `.tree-diagram`), belongs in `styles.css`. Neither repeats a token of the other.
  - Comments that only name a batch or finding ID (keep the explanation, drop the marker). Never drop explanatory comments; they are not counted against any budget.
  - Shallow nesting where a block repeats one parent (charts, axes). One level only.
  - Breakpoint pairs and their exact bounds; the documented gaps (789.33–790.4 px, 1066.67–1066.72 px) stay unless the user decides otherwise.
- Write `<report>/survey.md` in the shape of `.local/reports/frontend/20261126-css-survey/survey.md`: findings, then a table `Batch | Change | Visible effect | Check`, the order, and the expected byte and gzip effect. Keep anything with a visible effect in its own batch, marked as a design decision.
- If nothing is worth a change, say so and stop. Do not churn the sheet for its own sake.

## 2. Ask

Present the batches and ask which to do (default: every no-visible-change batch). Quote the user's answer in the record. Do nothing else until they answer.

## 3. Implement

- No visible change unless the user chose a visible batch.
- Merge only real duplicates. Do not join unrelated components because they share one declaration.
- Tokens only for identical values. A rem value that scales with the root font (the result badge's `0.2rem`) stays rem. Status colours go through the `--sd-tone`/`--sd-tone-soft` mapping.
- Breakpoints use range syntax with the current exact bounds.
- After nesting or moving rules, check source order: moving a rule changes which equal-specificity rule wins (the 26 November pass found zero-duration dots taking the status colour this way). `tree.css` comes after all of `styles.css`, its breakpoints included, so a rule that moves between the sheets changes its place in that order.
- Tests ask which value applies, never how the sheet is written: use `web/tests/css-rules.js` (`loadStylesheet`, `get`, `expectStyle`, `setting`). Only the tests of how tokens are written and of which sheet holds what (`design-system.test.js`), and of what each packaged sheet holds (`build.test.js`), may read the text. If the helper throws on new syntax, extend it with cases in `css-rules.test.js` instead of working around it.
- Mutation check for the rules this pass touched: a script in the run dir (model: `.local/reports/reviews/20261126-css-pass-sol/mutate_tests.py`) removes or alters each one, confirms a test fails, and runs one harmless control that must pass. Restore the sheet after each mutation.

## 4. Validate

`npm --prefix web test`, `npm --prefix web run build`, Python discovery (`-m unittest discover -s tests -t .`), `python -m tests.source_size` (authored and packaged bytes against the baseline), `git diff --check`, `.local/tools/check-docs.py`.

## 5. Browser comparison

The parsed-rule tests cannot tell which elements a selector reaches or how layout moves; the browser can.

0. If `.local/reports/frontend/20261227-tree-stylesheet/` exists, copy its `ab.mjs`, `states.mjs` and `unreached.mjs` into the run dir and use them instead of steps 2–4: they drive headless Chrome over the same pages and more (hover, focus, pressed, reduced motion, forced colours, a coarse pointer, rare states) and list the selectors no comparison reached. Its README says how. A fresh profile per process; delete the profiles afterwards.
1. After the candidate build, copy `<run>/before.css`, `<run>/before-tree.css` and `.claude/skills/css-tidy/ab-compare.js` into the ignored `dashboard/static/app/`. A rebuild empties that folder, so copy again after every build.
2. `preview_start` `dashboard-native` (port 5571, local SSISDB). If `tabs_context` says the pane is hidden, ask the user to show it.
3. On each page load, inject the helper (the page's CSP forbids `eval` but allows same-origin scripts):
   ```js
   const script = Object.assign(document.createElement('script'), { src: `/static/app/ab-compare.js?${Date.now()}` });
   await new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; document.head.append(script); });
   await cssAB.load(['/static/app/before.css', '/static/app/before-tree.css']);
   ```
   Then `cssAB.compare({ theme: 'light', control: true })` and `cssAB.compare({ theme: 'dark', control: true })`, one theme per call on large pages (the tool has a 45 s limit). The control must read `seen`. Each result lists the count and a sample of differences, and how many sheets it swapped: two once the Tree tab has been open, otherwise one.
4. Coverage, at about 420, 700, 790, 1067 and 1400 px (`resize_window`; a media-query rem is 16 px, so the breakpoints are about 501, 789/790 and 1067 px):
   - Overview with the timeline, every disclosure and a picker open;
   - an execution on every tab with disclosures open (a failed run, and one with many result badges);
   - standalone History with a scope loaded, the chart and a suggestion list open.
5. Expect zero differences, or name each accepted one and why it has no visible effect. A difference only on a row that is flashing after a refresh is the animation: wait and repeat.
6. Without the headless scripts: the in-app browser cannot emulate reduced motion, forced colours or a coarse pointer, and does not cover hover, focus or fractional widths. List them as not run; the parsed-rule tests cover their rules.
7. Write the table of pages, widths, themes and results to `<run>/ab-results.md`. Remove the copies from `dashboard/static/app/` and rebuild before measuring the packaged size.

Helper pitfalls already fixed in `ab-compare.js`: `document.adoptedStyleSheets` is a live array (copy it before restoring), and `body.querySelectorAll('*')` leaves out `<body>`.

## 6. Review

Codex reviews; Claude implements. Write `.local/reports/reviews/<YYYYMMDD>-css-tidy-sol/brief-<n>.md` and run `.local/tools/codex-sol.sh read-only <brief> <last.md> <log>` in the background (`.local/venv314/Scripts` on `PATH`; check the log header for `gpt-6.2-sol` and `max`). The brief gives the baseline, the chosen batches with the user's words, the A/B coverage and what was not run, and this standard: *report P1–P3 only if a realistic stylesheet edit would change the screen and still pass both the tests and the browser procedure; further test hardening is P4.* Fix accepted findings and send the next round. If two rounds in a row ask only for test hardening, ask the user whether to continue.

## 7. Record and finish

- Put the receipt in the commit message: batches and the user's words, review rounds and the accepting round, validation counts, A/B coverage and the conditions not run, authored and packaged byte deltas. While the run is open it has a `docs/PROGRESS.md` entry like any code task; once committed, reduce it as that file's documentation-maintenance rule says (styling entries may be dropped).
- Change `docs/ACCEPTANCE.md` only if the procedure itself changed.
- Remove `.active` once no process of the run is left. Commit only on the user's word, on `dev-next`; never push.
