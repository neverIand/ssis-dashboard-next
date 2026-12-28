---
name: ui-smells
description: Sweep the native pages for the signs of generated UI in the article "LLM UI Smells" (kept in smells.md) - surplus text, internal terms, badges for normal states, unmotivated decoration, cards in cards, marketing copy. Look at every screen, report on every point of the article, the user picks batches, then change, test, Codex review and record. Only when the user asks for a UI smell or "LLM smell" sweep.
disable-model-invocation: true
---

# UI smells

One run = one pass over the native pages: read the article, look, report, the user's choice of batches, implementation, checks, review, record. Follow `AGENTS.md` and `docs/installation.md#local-artifacts`. Keep one plan step per stage. The legacy pages are out of scope. Earlier pass: 26 December 2026 (`5fc7e71`, `.local/reports/frontend/20261226-ui-sweep/findings.md`).

[smells.md](smells.md) is the article, and the measure. Read it in full at the start of every run, not from memory and not from this file. Each smell has three parts: what it looks like, why it happens and the fix. Judge by the first and propose the third. This file only says how to apply it here, and where the user has decided otherwise.

`<py>` below is `.local/venv314/Scripts/python.exe -B`.

## 0. Start

- Require a clean tree on `dev-next` and no other `.active` run. Otherwise ask whether to wait. Work on a branch `feature/ui-smells-<YYYYMMDD>` from `dev-next`.
- Record `HEAD` as the baseline. Create `.local/tmp/ui-smells-<YYYYMMDD>-<NN>/` with `.active` (the run dir) and `.local/reports/frontend/<YYYYMMDD>-ui-smells-<NN>/` (the report dir), with the same number.
- Read `smells.md`, then the findings of the earlier passes, for what was decided and why. Look up later decisions of the user in `docs/PROGRESS.md` (Tree view, Next actions) and `git log`; the list in [section 2](#2-report-on-every-point) may be behind.

## 1. Look (read-only)

- `node .claude/skills/ui-smells/survey.mjs > <run>/survey-raw.md` lists the texts it finds in the native templates and `web/src`, and candidates for each smell from those texts and the parsed stylesheet. Read the whole list of texts: a word list cannot find a sentence that explains the obvious. Its hits are candidates and most are fine; an empty section does not clear a smell. It does not see: single lower-case words in scripts, numbers, what fills the `…` of a composed text, text the server sends, and styles or colours set in scripts. Some of what it lists is code, not text.
- Then look at the pages. A text that reads well in a list can repeat the label beside it, and nested frames, weight and movement show only on the screen. Build first (`npm_config_cache=.local/npm-cache npm --prefix web run build`). Previews, with `preview_start`:
  - `ux-preview-synthetic`, and `ux-preview-events-fail` for failed event reads;
  - `dashboard-native` for real data, with the user's SQL Server running. It polls; it has no live updates;
  - live updates: with that SQL Server, run `<py> .local/tools/browser-acceptance/serve.py <run> --live` in the background and take the port from `<run>/flask.json`. `/api/v1/meta` must report `capabilities.change_stream` as true and the page must say "Live". Create `<run>/flask.stop` to end it.
- Write `<report>/coverage.md`, before the findings: `ID | Screen | Part | State | How reached | Theme and width | Result`. Write all rows first, from the three entry points (`web/src/entry-*.js`), the templates and the branches in the render modules, not from memory; fill in the results while looking. Each part of a screen needs Light and Dark, at about 1400 and 420 px; a state that changes only a text needs one of them. Result is "seen" or `NOT RUN` with the reason. At least:
  - **Overview:** counts, table, the first and a later page, every picker open (Folder and Project with and without a match, Package typed, cleared and applied, Status with choices, Created with exact times and an invalid range), Reset, Reset invalid filters, the × in each field, the timeline closed, open and with a selected bar, the narrow header menu;
  - **Execution:** one that succeeded, one that failed, one that runs and one that ended; every tab; for each filter its open and its filtered state; tips and disclosures open;
  - **Tree and Package file:** nothing selected, a step and a package selected, loops and packages closed and open, before a file, with a file, a refused file, another package's file, Expand view and Restore view. The iteration dial, in an execution of `Master.dtsx`: an open loop has it in the recorded tree from three iterations on offer, in the package file from two recorded ones; in both look at a loop below that, one just at it (the low dial) and one with more than twelve of which some failed (the tall dial with its strip and the buttons to the next failure); then Failed iterations only in the recorded tree;
  - **History:** the tab and the standalone page, before a search, with suggestions, an exact and a pattern search, no match, the chart and its table;
  - **States of each:** loading, empty, failed with nothing shown, failed with the previous rows kept, partial data, an execution that is denied or not found;
  - **Refresh:** every word of `refreshStatus` and `streamStatus` in `display.js`: Polling, Paused (by the user, and a hidden tab), Retrying, Stopped, Ended, Connecting, Reconnecting, Live, and Polling after live updates failed; and in an ended execution both Refresh failed (the whole refresh failed) and Ended with one section's error;
  - **Switches off:** Events (the note, the counts as links to the old pages, the link shown with errors), Values (the notes in Parameters and Overrides), `override_values` alone (values redacted by policy), and sensitive values;
  - **Source:** one row for the comments and explaining strings of `web/src` and the templates, one for the titles and assertion messages of the tests in `web/tests` and the frontend tests in `tests/`, each with the files read. Leakage counts there too.
- If the hidden browser pane cannot show a state, use headless Chrome. For a state no preview offers, let a stub server in the run dir answer with it.

## 2. Report on every point

Write `<report>/findings.md`:

1. One table with a row for **each example** of the article, not one per heading: `Point | Result | Coverage rows`. The rows are:
   - the examples before the eight smells: parallax, glowing orbs, blur filters, needless eyebrows, an animated gradient border, a glowing backdrop, a pulsing dot, and in "Why LLMs Emit Slop" the request to run in the browser that became a claim in the header;
   - every example under "The Smell" of the eight smells. Leakage and marketing copy have six each. Others name several things in one sentence: in 4 the button colour, the diagonal gradient and the blurred background, in 5 the notch or coloured tab, the nesting and the uniform grid;
   - each check of the closing checklist, pass condition and red flag;
   - the summary rule: anything that is there only to show that it could be made.

   The result is a finding's ID, "kept" with the decision, or "none". Each names all coverage rows it applies to, and which of them were `NOT RUN`.
2. The findings: `ID | Smell | Place (file:line and screen) | Now | Proposal`. Quote the present text exactly and write the new one out. For a removal, say where the information stays, or why nobody needs it.
3. What was kept on purpose, and why.
4. What is missing. The sweep is **partial** while a point of the article has no row or no result, a reachable state has no row, a row is `NOT RUN`, or a result does not account for all its rows. Say so in the report and to the user. A gap the review finds makes it partial until it is closed.

What the article asks, and what to look at here:

| Point | The article's measure | In this project |
| --- | --- | --- |
| Core | A flourish or a layout orients the user, communicates state, reduces cognitive friction or guides attention to a high-priority action. Otherwise cut it. | Ask it of each animation, transition, blur, shadow, gradient **and border**. Include movement driven by scripts, such as the dial's. |
| 1 Eyebrows | No label above a heading that already says what the section is. Monospace labels and numbers only for real terminal output or serial numbers. | Monospace is used for error text, raw values and a step's path. That is this project's practice, not the article's rule: judge each use. |
| 2 Leakage | Does the person using the tool care about it? If not, delete it: build tools, architecture, the client's brief, the prompt's goals, the server's state in place of the person's, a database field as a label. | Ask whether the sentence changes what the person does or decides. That a package file is not uploaded or stored does: it can hold connection strings. It stays, once. SSIS's terms (package, executable, catalog, event handler) are the users' words and stay, as do real task names. A term `docs/usage.md` or the API needs may still be wrong on the page. |
| 3 Badges | Three rules: a badge is for an exceptional change of state; pills appear only for dynamic, critical or non-default states; only a process that is running in the background may animate one. | A state that every row carries says nothing: check on real data how often it is the normal one. In the refresh label, green Polling is the configured state and amber Polling a fallback after live updates failed. |
| 4 Purple, gradients | High-contrast neutrals and one deliberate accent of the product's own. No gradient where a flat colour works better. | Colours come from the tokens. For other hues see the status mapping in `styles.css` and `docs/usage.md`. |
| 5 Cards | Separate by space, a rule or type before a border. The primary workspace large and **asymmetric**, secondary details compact. No notch or coloured tab on a top edge, no card in a card, no rigid grid of identical boxes. | Count the frames around one piece of content. Tables and the containers drawn in a diagram are data, but their borders and levels are judged too. |
| 6 Emoji, icons | No emoji in controls or headings at all; elsewhere no emoji as a prefix on everything. One consistent set of a single weight, monochrome or of one palette; each icon adds clarity. | Icons are drawn in `controls.html`, `ui.js`, `diagram-frame.js`, `render-package-file.js` and `styles.css`, with stroke widths from 1.3 to 2.4: compare how heavy they look at their size. `⚠` and arrows are text characters: check that each is needed and does not turn into a coloured emoji. |
| 7 Marketing copy | Literal, humble copy: no such verbs, taglines, "not just X" formulas, stacked slogans or empty greetings. No hint that repeats its button: a clear label and no sentence. No instruction as the label of a disabled button. | Also sentences that explain what the screen shows anyway. |
| 8 Tasteful AI | The look matches the medium and the problem. Four signs: warm cream background, editorial serif with a monospace face, terracotta, clay or sage accents, decorative `//`. | An operations tool that people read for hours. Judge the look as a whole: one matching colour is only a candidate. |

The user's decisions outrank the article. These stay, listed as kept, without a proposal:

- the refresh label with its dot: "Polling" in green, "Ended" (3, 4 and 7 December 2026);
- nothing above a diagram while no step is selected: no room kept for its details and no hint (27 December, in place of the hint of 26 December);
- the look of the iteration dial, and the colours and dot grid of the tree (22 to 26 December);
- the green badge for successful results, everywhere (26 December).

Add later decisions here, with their date and how far they reach.

A text is not surplus only because it is long. Keep what prevents a wrong reading (partial data, unknown results, inclusive and exclusive bounds, a value hidden by policy), what a screen reader needs, and the only name of an icon. Move an explanation of behaviour to `docs/usage.md` before it leaves the page.

Before the user sees the report, Codex checks it, also when it proposes nothing. Run it as in [section 6](#6-review) with a brief of its own, question 1 there, and these: is a proposed text right in every state that can show it, does a removal take information or an announcement for screen readers away, and does a finding go against a decision of the user? Close the gaps it finds, look at the states it names, and send the corrected report again while the review does not accept it, within the rounds of section 6.

If nothing is worth a change after that, say so, record the review and what was not looked at ([section 7](#7-record-and-finish)), and stop.

## 3. Ask

Group the findings into batches, normally: surplus text, internal terms, marks for normal states, long tips, and looks. Keep changes of look apart from changes of text, one batch for each choice the user can make on its own, with a picture of now and a draft of the proposal. Present them, say which you recommend, and ask which to do. Quote the answer in `findings.md`. Change nothing before it.

## 4. Implement

- Keep to the chosen batches. Do not reword text that is right. Do not fill the gap a removal leaves with other text; a more exact label may replace a label with its hint.
- Write as the article asks: literal, direct, plain nouns and verbs. Do not let the user's request, the article or the reason for the change leak into the page. As before in this project, use sentence case and one word for one thing on all pages and in `docs/usage.md`.
- Before replacing a term, check in the code and the API contract that the new text is true in every state that can show it.
- Remove what a removal leaves unused: markup, styles, `aria-describedby` targets, test hooks. Keep a name for every control. An icon-only button needs its name.
- Update the tests to assert the whole new text, not a part of it, and update `docs/usage.md` and any other document that quotes the old one (`git grep` it).
- No API, SQL or behaviour change. If a text shows that the behaviour is wrong, report it as its own task.

## 5. Check

- In this order, since tests read the built assets: the build, `npm --prefix web test`, Python discovery (`<py> -m unittest discover -s tests -t .`), `<py> .local/tools/check-docs.py`, `git diff --check`.
- Look at every changed place in the browser again, in the states that can show it, at 1400 and 420 px in Light and Dark: no overflow, no cut text, no console error, no gap where something was removed.
- Run the survey again and compare it with the first. For each replaced text, check the places the batch changed; a word may stay elsewhere for a reason the findings name (on 26 December "Bucket" in the timeline's controls and "Start/end recorded" as the name of an icon).
- Go through the core question, the closing checklist and the summary rule once more for every changed component.

## 6. Review

Codex reviews twice: the report before the user chooses ([section 2](#2-report-on-every-point)) and the change after the checks. Claude implements. Write `.local/reports/reviews/<YYYYMMDD>-ui-smells-<NN>-sol/brief-<n>.md` and run `.local/tools/codex-sol.sh read-only <brief> <last.md> <log>` in the background (`.local/venv314/Scripts` on `PATH`; check the log header for `gpt-6.2-sol` and `max`). Give the baseline, `smells.md`, the coverage, the findings with the user's words, the decisions that are not open, the checks and what was not run. Ask above all:

1. Compare `coverage.md` with the pages and the code, and `findings.md` with the article, row by row: is a reachable state or an example missing, and does each "none" rest on rows that were seen?
2. Is a new text wrong or misleading in a state the code can reach?
3. Did a removed text carry information that neither the page nor `docs/usage.md` gives now?
4. Is an old term, a dead rule or a stale test left?

Fix the findings you accept, rerun the checks they affect and get an accepting review. If a review ends with "accept with changes" and asks only for documentation (the report is documentation), apply them without another round. At most five rounds for each of the two reviews, then ask the user. Number the briefs of the report `report-<n>` and those of the change `brief-<n>`.

## 7. Record and finish

- While the run is open it has a `docs/PROGRESS.md` entry. Before the commit, reduce it to a line in the completed index with the change in authored and packaged size (`<py> -m tests.source_size`), so that nothing is left to commit afterwards.
- Put the receipt in the commit message: batches and the user's words, checks, review rounds and what was not run.
- Say whether the design system artifact quotes or shows something that changed, and what in it would need an update. Update it on the user's word.
- Stop the servers this run started and remove `.active`, also when the run stops early.
- Commit accepted work on the run's branch as the user's standing rule allows. Merge it into `dev-next` and push only on their word.
