# Using the native dashboard

This page explains the behaviour of the native screens at `/app/` that the screens themselves do not show. Start the application by [installation](installation.md#run-locally); the server settings named here are in [configure](installation.md#configure). Request limits, paging and timing rules are in the [API contract](API_CONTRACT.md) and [architecture](ARCHITECTURE.md).

## Header and settings

- If the SQL server label cannot be read, the header shows **Server unavailable** and the page works on without it.
- If the settings cannot be read, the page offers **Retry settings** and never guesses defaults.
- **Execution ID** in the header opens an execution by its ID, for example one from a job log, whatever the filters and the period of the page. A leading # is ignored. The page of the execution says when there is none with this ID, or none that you may see.
- Where the header links, execution ID, server label, display timezone and theme choice would wrap below a second header row (a narrow screen, larger text or a long server label), a **Menu** button beside **SSIS Dashboard** shows them as a list below it. Escape on the button or inside the list closes it and returns the focus to **Menu**; a press elsewhere on the page or moving the focus to another control also closes it.
- The theme and the standalone History chart's open or closed state are the only preferences kept in the browser, and neither holds catalog data.

## Overview

### Scope and filters

- Changing **Folder** clears **Project**.
- **Use exact name** applies the typed text as an exact name, including a project name across all folders. `all`, wildcard characters, `+` and `/` are ordinary name characters here.
- **Status** changes apply when you press **Done**, click outside or tab out; Escape discards them.

### Created range

- **Relative presets.** Today, Last 24 hours, Last 7 days, Last 30 days and Last 180 days stay relative in the URL. Page one works its window out again from server time on every refresh. A deeper page of the executions keeps the exact window it was opened with; the pages of the [packages](#packages) are numbered, and each refresh works the window out again. Presets longer than the server's maximum range are not offered. Today runs from local midnight, so it is hidden once it grows past that maximum, and an open Today page then stops with a note to choose another window.
- **Hidden presets.** A preset longer than `API_MAX_RANGE_HOURS` is hidden, so Last 180 days needs at least 4320.
- **Default window.** It uses the server default (`HOUR_SPAN` hours).
- **Custom range.** It applies only on **Use range**. Calendar dates use the display time zone. A date-only range includes both dates, and **Include time** makes the end exclusive.
- **Blank bounds.** A blank bound keeps its server default: a blank From starts `HOUR_SPAN` hours before the end, and a blank To is `AS_OF_DATE` when set, otherwise the current time. Reopening an applied range shows its blank bound blank.
- **Reopening a range of dates.** A custom range whose bounds fall at the start of a day reopens as those dates, with **Include time** off. Its label shows the dates.
- **Switching Include time.** An applied bound you have not edited, or a valid exact timestamp, keeps its instant where the new form can show it: any time with times, only a day's start without. An exact timestamp kept this way stays as entered. Exact text that does not parse stays as typed, and **Use range** refuses it. Other bounds take the dates or times their fields show.
- **Effective window.** The window actually used appears in the count hint above the cards.
- **Clock changes.**
  - A date starts at its first real instant: after the change when midnight is skipped, the earlier one when it repeats. An end date before a date that is skipped entirely runs to the next real day.
  - A time that a clock change repeats asks which occurrence; a skipped time is rejected.
  - The browser and the server each use their own time zone rules, so a zone whose rules changed recently can resolve differently until both are updated.
- **Exact timestamps.** They take RFC 3339 with Z or an offset and up to seven fractional digits, kept as entered. Explicit bounds stay fixed on refresh.

### What the counts cover

- The summary cards count **all statuses** in the same folder, project, package and creation window, even when the table shows only some statuses. A table with no rows can therefore have non-zero cards.
- **Failed** includes status 6, *Ended unexpectedly*.
- Unknown status codes are shown and counted in Total and Other.
- The window includes From and excludes To.
- **Reset** clears status and time but keeps the scope and table order.
- Back, Forward and reload restore the selection, order and page size from the URL. An invalid URL asks for **Reset invalid filters** instead of guessing.

### Table

- Folder and project links in a row apply that row's exact scope.
- `—` means missing, while 0 is a real zero. A running execution shows its elapsed time in the Duration column, labelled "elapsed", with the typical duration beside it when there is one. Past the typical duration the time is amber and the row has an amber edge; a failed row has a red one.
- Where the table is wider than the page, the status stays in view at the right while the rest scrolls. The History table and the Executables tab do the same.
- Column headers order the whole result on the server, not just the page. A faint ↕ marks a column that sorts; the sorted one shows ↑ or ↓. There is no page count. A page link that has expired starts again at page one, with a notice.
- If the counts fail but the list does not, the rows stay. Denied access clears both.

### Timeline

- The timeline counts executions by **creation time**, for the selected folder, project, package and statuses across all pages. The cards stay all-status. Other covers the remaining current statuses, and edge buckets count only executions inside the range.
- Failures, unexpected ends included, stand at the bottom of a bar and are drawn at least about 4 px high, so that one among many can be seen. The other parts make room for them. The selected bucket's text and the data table give the exact counts.
- Hover over or focus a bucket for its values, move with Left, Right, Home and End, and show its executions in the list with Enter, a double click or **Show this bucket**.
- Clock changes produce 23- or 25-hour days, repeated hours with different offsets and skipped dates.
- The timeline opens by **hour** for a range of up to 49 hours (two calendar days, one of which may have 25) and by **day** for a longer one. With `API_MAX_TIMELINE_BUCKETS` below 51, by hour only up to two hours less than that setting. A growing range, such as Today, can pass that point at a refresh. Once you choose Day or Hour, that stays until the page is reloaded.
- **Hour** is unavailable when the range is longer than `API_MAX_TIMELINE_BUCKETS` hours, and an open Hour timeline then switches to Day; after that the range decides again. A range at or just under that limit can still need too many buckets when it does not start on the hour. The timeline then shows an error and automatic refresh of the whole Overview stops, while the list and cards stay. Choose Day, a shorter range or close the timeline. With a very small limit, days can be too many as well: a range that touches eight dates needs eight. If a refresh of the list fails and the previous list page stays, a timeline that has not loaded says so, and its **Retry** reads both; if no list page is available, the timeline is hidden and the list has the **Retry**.

### Packages

**Executions | Packages** in the toolbar of the table changes between two views of the same filters. The Packages view has one row for each package that ran in the period, and the address keeps it, so a link, a bookmark and Back open it again.

- **Rows.** Packages that need a look come first: a last run that failed or ended unexpectedly, then other outcomes such as cancelled, then running ones, then those that succeeded. Every column with a ↕ orders the whole list.
- **Error.** The first error message of the package's last failed run in the period, without the words that SSIS puts round a message of the database; the tooltip has the text as SSISDB holds it, up to 1,300 characters. Grey means that a later run did not fail. Press it for the errors of that run. "No error recorded" leads to all its messages. Without access to events there is no error. On a narrower page the message stands beneath the package.
- **Duration.** That of the last run, with the typical duration below it: the mean of up to five successful runs that ended before this one started. Amber means a run past it, or one that succeeded and took at least 50% longer, in whole percent as in History.
- **Latest runs.** Up to ten, the newest at the right, also from before the period. A tall red bar failed or ended unexpectedly, an outline is running, grey is another status.
- **Runs** and **Failed** count the runs in the period and open them in the Executions view.
- **Cards.** They count packages by the status of their last run in the period, and the Status filter works on that status as well. **No run** counts packages that have a run among the newest 20,000 executions, but none in the period (for an account with rights on single executions: among the newest 20,000 IDs); it is not possible to tell a package that is late from one that is not scheduled any more. A card can be pressed before its number is there.
- **Ways on.** The name of a package opens its History, with **← Overview** back to this list. The last run opens the execution.
- Rows and counts come first. Then follow, at the same time, the errors and one read for the latest runs, the typical durations and the No run number. If one of the two fails, the rows stay without what it holds and the status above them names it. The No run list comes whole with one read.

### Refresh and automatic refresh

- **Timing.** The next automatic refresh waits for the longest of: **30 seconds after the previous cycle finished**, five times that cycle's length, or the failure backoff. The backoff grows through 30, 60, 120, 240 and 300 seconds after consecutive temporary failures. No wait exceeds five minutes.
- **Live updates.** When the server has them on ([configure](installation.md#configure)), a change notification that the page has not yet read starts a refresh early, after any refresh already running and unless a failure backoff holds; notifications a completed read already covers are merged. While the stream covers the page, the page shows no unfinished execution (running, pending, stopping and the like) and no failure backoff holds, the next automatic refresh waits five minutes from the last successful full read instead of 30 seconds. Without a secure context (HTTPS, or a page on `localhost` or `127.0.0.1`), or where the browser or a policy withholds a feature they need (Web Locks, `BroadcastChannel`, `EventSource`, `crypto.randomUUID`, `performance.now`), the page refreshes on its timer; the refresh label's title says so.
- **Hidden tabs.** A hidden tab starts no new refresh; one already running may finish. Coming back runs one refresh only if it is due, nothing else is running, and automatic refresh is still on. Coming back earlier changes nothing, except that with live updates on, a notification still pending from before the tab was hidden, or the stream's resync on return, can start a refresh early.
- **Temporary failures.** A lost connection, a time-out or an unavailable database is retried with the backoff above.
- **Stops.** Automatic refresh stops after denied access, an invalid response, a request the server refuses (such as the Hour timeline case above) or a server configuration or permission problem. Only the last one says the connection or permissions are not configured correctly. It resumes when you retry, change the selection, or pause and resume once the cause is fixed.
- **Pause.** **Pause auto refresh** keeps manual Refresh available and carries across selection changes. The pause belongs to the browser history entry: a reload, Back or Forward from another page, and the reload of a page the browser had kept in its back/forward cache restore the pause saved on that entry. Back and Forward between selections on the page you have open keep its current pause instead, and save it on the entry they reach. A new visit, including the **Overview** link from a detail page, starts with automatic refresh on.
- **Back and Forward.** Back or Forward between selections within the open Overview can return to a deeper page you had reached. A page that loads again starts at page one.
- **Previous data.** After a refresh that fails for the moment, the previous rows and counts stay and a note beside the controls says so, with the update time in the title; if the period has moved on, counts and a timeline that could not be read again are cleared. A page move that fails clears the rows, the counts and the timeline.

## Execution detail

- `/app/executions/{id}` works directly, independently of any Overview filter. Refresh and automatic refresh follow the Overview's rules.
- **Caller** in the summary is the account that created the execution, as SSISDB recorded it. A job usually runs under a service or proxy account and a person under their own, but the name alone proves neither. SSISDB does not record the computer the request came from.
- Once a read shows the execution has ended, the current refresh finishes and automatic refresh stops; manual Refresh stays available.
- A Failed (status 4) execution opens on Errors when Events are allowed. Every other execution opens on Executables, including status 6 (*Ended unexpectedly*), although the cards count it as Failed. A URL fragment can select a tab and category.
- Every tab opens at page one in its default order in a fresh or reloaded page, with an empty event search and **All** parameters. A tab's order stays out of the URL.
- A tab that a server capability switch turns off stays visible with a note and reads nothing. Turning value access off disables both Parameters and Overrides.
- A temporary error keeps the previous data, labelled.
- If the execution itself is denied, not found or invalid, the whole page is cleared and automatic refresh stops.
- In a tab, denied access or invalid data clears that tab only. A "not found" for the execution clears the whole page, while a History "not found" clears only History.

### Executables and package calls

- The page is named after the entry package, the one used to start the execution. Packages it calls are on the **Package calls** tab.
- **Events** leads to the messages of the step, or to its errors if it failed ([Events](#events)).
- A repeated executable ID shows each invocation separately. Result and duration are separate, and what is recorded depends on the execution's logging level.
- While the execution is running, a step that has started without an end or a recorded result shows **Running** as its result; it still sorts as a missing result. Any other step without a result shows a dash, which screen readers announce as "No result recorded": the logging level did not record one, or its end was never seen. The duration of an unfinished step stays empty.
- The **Recording** column of the package calls is empty when a start and its end were matched. **End unconfirmed** means no unambiguous end was seen. Neither is the child package's result.
- Calls and events without an event ID cannot be listed; the toolbar says when there are any, and an empty table says so in place of its rows. **Some may not be recorded** means that the list may be incomplete.
- Executables open ordered by start time. Each column header orders by that column (**Executable** by name, **Result** by its code) and a second press reverses it. Missing times, durations, results and names come last in either direction, and a duration counts only an end at or after its start. Names compare as the catalog's collation does; rows that tie go by statistics ID.
- **Result** and **Search** choose the executables that are listed, on all pages. **No result** lists those without a recorded one, running steps included. Search is literal (no wildcards), ignores case and looks in the name, the package and the execution path, so the name of a container also finds what ran in it; it waits for **Search** or Enter. **Reset** lifts both. For an account that may read single executions only, a search among 20,000 steps can take up to about 10 s, much as their list by start time does without one.
- Package calls open ordered by start time. **Package**, **Started**, **Ended**, **Duration** and **Recording** headers order by that column (a second press reverses it; **Recording** puts matched starts and ends first). Missing names, ends and durations come last in either direction. Every order matches the starts and ends of all calls of the execution before it picks the page.

### Tree

The Tree tab draws the recorded executables of the execution as a diagram.

- Each package is a box with its steps, named after its file and marked with an icon. A line joins it to the step that called it, from a dot on the edge of the box, and the boxes a package calls stand to its right.
- The steps of a box hang on a line, each with its result as its node. What a container or a loop holds stands further in, on a line that branches off; the button beneath its name opens it and says what it holds, for example "70 iterations · 4 failed · 70 packages": 4 of the iterations hold a failure, and 70 packages are called from inside. Loops start closed.
- An open loop with three iterations or more shows one of them at a time, picked on a radio dial; one or two are listed. It opens at the first failed iteration, or at the newest if none failed. The steps of the iteration on view stand beneath the dial on a ground of their own.
  - Drag the scale, or press a place on it. The time in the corner runs from the first start to the last end recorded in the iteration, so it can differ from the sum of its steps; it is a dash where a time is missing. Each bar is that time against the longest one in the loop; a red triangle is a failure. Loops with more than 12 iterations have a strip of the whole loop beneath, which takes you to any place in it.
  - Turn the ridged wheel by dragging it, press its arrows for one step, or hold them. The buttons with the red triangle go to the previous or next failed iteration.
  - By keyboard, Tab leads from the loop's row to the dial; the arrow keys, Page Up, Page Down, Home and End turn it. A screen reader reads the iteration on view with each step right beneath the dial, and says which one a button with the red triangle went to.
  - What you open or close in one iteration is open or closed in the others too, and the selected step stays selected in the next one if it is there, so its details can be compared. A loop that opened at its newest iteration, or was turned to it, follows new ones as they arrive, unless one of its steps is selected or you are turning the dial; one that opened at a failure stays there.
- The round button at the right of a package's header closes the package to its header, with the packages called from its steps. The step that calls a package does not close it: the box stays on view as long as that step does.
- **Collapse all** closes everything but the package at the top; **Expand packages** opens packages and containers again, not the loops you left closed; with **Failed iterations only** it also opens the way to each failure. **Failed iterations only**, a check box offered once a failed iteration is loaded, opens the way to each failure, new ones included when the tab refreshes, and hides the other iterations; what you close there stays closed; everything else stays as you had it, and switching it off brings your own view back.
- Select a step to see its result, times, ID and full path above the diagram; nothing stands there without a selection. The button at the right end of these details opens the step in Events: **Show errors** where a failure is recorded at it or in what it holds, **Show messages** otherwise; a path stands for all its rows, so the events of repeated runs at one path are listed together. The result icons on the line: ✓ success, ✕ in a filled circle failure, a slash cancelled, a dot completion, a question mark a result the dashboard does not know, an empty circle no result recorded, a small circle a step or an iteration without a row of its own. The tooltips of the results say so too.
- The diagram is at most as high as the browser window leaves room for while the page is not scrolled, and at least 300 px where it has that much to show. **Expand view** (the button with four corners) lets it fill the window; the same button, now **Restore view**, or Escape brings the page back. Drag with the mouse to move a diagram larger than its frame; to copy a name, select the step and copy it above the diagram. With the keyboard, Up and Down go through all steps, Right opens a step or goes to the package it calls, and Left closes it or goes back.
- The steps in a box are ordered by the earliest start recorded at or beneath them. The line does not say that a step waited for the one above it: steps can run in parallel.
- **No row loaded**: the loaded data holds something beneath the step and nothing for the step itself, so it shows no time or result; there may be more in the catalog. It does not say that the step runs, or how it ended.
- **Package start uncertain**, **recorded in …** and **Package not recorded** mark a step that its recorded paths and file do not place in the package of its box. Its result is its own, not that of the package.
- While an execution runs, or when it did not succeed, package starts are read too. A start is shown only while no executable is loaded at the same path; steps loaded beneath it do not hide it. **End unconfirmed** (a dashed circle) means that no end could be matched to the start without doubt, and a package whose header shows such a start has a dashed border; **Start/end recorded** (a circle with a line) is not a result. Several starts of one package, and starts that the rows dispute, are listed as rows instead.
- At most 2,000 executables, in statistics-ID order, and 200 package starts, those without a confirmed end first, are read; the tab says when there are more. Each refresh reads them all again, and counts cover what was loaded: rows can be added or removed during a read. Rows without a usable path are listed under **Unplaced rows**.

#### Timeline

**Timeline** in the toolbar of the Tree tab shows the same steps with their times: a row for each step, and a bar from its start to its end. Where bars overlap, the recorded times overlap. The bar of a package, a container or an iteration covers all it holds, waits included, so to see what ran in parallel compare the solid bars.

- A solid bar is a task in the colour of its result. A thin bar with ends is a package or a container. A dashed one spans what is recorded in a step that has no row of its own. A bar open at its right end has a start without a confirmed end.
- The step that calls a package and the package itself share a row when both are recorded with the same result, their starts and ends lie less than a second apart, and at least nine tenths of the time of each is common to both. The times in the row are those of the call; the tooltip of its bar has those of the package. The file name stands beside the name of the step.
- The bar of a loop has a part for each iteration, red where a failure is recorded in it. Loops start closed. Press a part to see the steps of that iteration, or use the arrows beside its name; by keyboard, Right goes from the open loop to these arrows and Left back. One or two iterations are listed instead when the loop is open.
- **Fit all** shows the whole execution, **Fit step** the selected step; − and + zoom out and in around the selected bar. While only a part is on view, a strip above the axis shows the whole execution: press or drag in it to go elsewhere. An arrow at the edge of a row says on which side its bar is; select the row to go there.
- **No step recorded** marks a time of at least 1 s and 1% of the execution in which no step has a row. Containers and packages do not count, not even one without a recorded step in it. It can be time that SSIS spent before the first step, between steps or after the last. It is marked only when the execution has ended and its steps and package starts have been read in full since. A step recorded without its start counts as running until its end.
- Times are those that SSISDB recorded, and a step is recorded when it ends, so a step that is still running has no bar. Steps without a start time have a row without a bar.
- Selecting a step, its details, **Show errors**, the keys and **Expand view** work as in the recorded tree.

#### A package file

**Package file** in the toolbar of the Tree tab shows a package as it is designed, from a `.dtsx` file on your computer; **Recorded** leads back. The file is read in the browser. It is not sent to the dashboard's server, and it is gone when the page closes or reloads.

- **Open file…** asks for the file. Its steps stand where the designer put them, with the containers open or closed as saved. If a container has steps without a position, as in generated packages, its steps are arranged by their constraints, and the toolbar says how many were arranged.
- If this execution ran a package with the same file name, each step shows the result and the time recorded for it. **Not recorded** means that the execution has no row for the step: it may not have run, or not have ended. A step whose name another one in the same container has, or that contains a backslash or a square bracket, always says so, as no row can be given to it for certain. **Not loaded** stands there instead when only the first 2,000 rows were read. The toolbar gives the result of the package, or says that the package is not recorded in this execution, or in the part of it that was loaded; the steps are then shown as designed.
- Select a step to see its details above the diagram. **Show errors**, at their right end where a failure is recorded for the step or in what it holds, opens its errors in Events, for a step in a loop those of the iteration on view; **Show messages** does so for any other step with a row of its own. Events goes by the path of the step, so events that another package recorded at the same path are listed too. The file stays open in the Tree tab.
- An open loop with more than one recorded iteration has the dial of the recorded tree, and the steps inside show the iteration it stands at.
- If the execution calls the package more than once, **Call** in the toolbar picks the call, with its number and named by the step that makes it, or by its whole path where that does not tell the calls apart. An ellipsis stands for the steps that all of these paths start with; the tooltip has the path of the package that was called. It starts at the first one whose package failed; a call without a result of its own counts as failed when a step in it did. If not all rows or package starts could be read, or the last refresh failed, the toolbar says that other calls may be missing.
- The file may be another version of the package than the one that ran. The toolbar says how many recorded steps are not in the file; a step that only the file has shows **Not recorded**, or **Not loaded** while rows are missing. A disabled one shows only **Disabled**, or **Disabled · Not loaded**.
- Where the paths of a row do not show for certain that it belongs to this package, its step gives the number of rows without a result, and the toolbar counts them. **Recorded** shows them as they are.
- The round button on a container opens it, which moves the steps right of it and below it apart; **Expand all** and **Collapse all** do so for every container.
- A line joins a step to the one that waits for it. Without a name it waits for success; otherwise it says **Failure** or **Completion**, and **fx** for an expression: **fx** alone needs only the expression, **Failure · fx** both, **Failure or fx** either. Dashed lines mean that any one of them is enough to start the step, otherwise all are needed. A line does not say what happened in an execution. The diagram tries more space between rows when labels overlap. If a condition is partly covered, the toolbar says so. Select the step the line leads to for the full condition. With several hundred labels on view they are placed in one go, so more of them may be covered; with about a thousand, or fewer in a package of many steps and lines, they are not kept apart, and the toolbar says so.
- A step with a hatched ground and the word **Disabled** is disabled. A dashed border alone marks a step in a disabled container.
- Select a step for its type, its recorded result and times, the steps it runs after and its path, which can be copied there. The keyboard works as in the recorded tree.
- The view shows the control flow only: no event handlers, no contents of data flows and no text of expressions. It reads package format 8 (SQL Server 2014 and later), up to 20 MB, 2,000 steps and 50,000 constraints, and says why it cannot show another file. A package encrypted as a whole cannot be read; one with only its sensitive values encrypted can.

### Events

- **Search** is literal (no wildcards) and matches the whole message, even when only its beginning is shown. Pressing it with the text that already applies does nothing, unless the last read failed; with the field emptied it lifts the search.
- Opened from a step (**Messages** or **Errors** in Executables, **Show messages** or **Show errors** in the Tree tab), the list holds only the events of that step and of what it holds, and names the step above the table. Search and the categories work within it; **All steps**, **Reset** or a count in the summary lifts it. An execution logged at None, and apart from errors and warnings one logged at Performance, has none to list. For an account that may read single executions only, not the logs of the catalog (`ssis_logreader`), all messages of one step can take long: about 9 s with 20,000 events.
- The earliest-error line appears only after the first Errors page of the whole execution is read, with no search or step and oldest first. That list takes errors of message type 120, which are all errors seen so far; an earlier `OnError` event of another type would be in the count but not named here. It is hidden once a list of errors reports that some have no public ID.
- Search text and the step stay out of the URL and browser history.

### Parameters and overrides

- Parameters open ordered by scope code (Project 20, Package 30, System 50, an unknown code at its numeric place), then by ID within each scope. The **Parameter**, **Scope** and **Type** headers order by name, scope or data type, and a second press reverses the order. Names and types compare as the catalog's collation does (with the usual case-insensitive collation, letter case and trailing spaces do not separate them); those that compare equal go by ID. A scope filter keeps the chosen order.
- The **Scope** presets show one scope or all. **Custom…** chooses several scopes and data types (the **Type** column; **All types** and **No types** tick or clear every type); **Done**, or a click outside, applies it, even while a page is loading (the new filter replaces that read, as a preset does), and **Esc** discards it. A preset then changes only the scope and keeps the types. With every box ticked, nothing is filtered, so an unknown scope or type shows too; a type matches only its exact name. While a custom filter applies, **Custom…** shows as pressed, its tooltip names it, and **Reset** beside it clears scopes and types. Like the order, it stays out of the URL.
- Overrides open ordered by property path; a second press on the **Property** header reverses it. Paths compare as the catalog's collation does; paths that compare equal go by ID.
- **Redacted (sensitive)** hides a sensitive value; **NULL** (a database null) and **(empty)** (a text without characters) are real values, in grey so that they differ from a stored text that reads the same; a screen reader says which it is. **Redacted (policy)** appears on Overrides when the server's override-value display is off; metadata then stays visible with a hint, and a sensitive value still shows as sensitive.
- **Value set** appears when the catalog reports that the parameter was given a value for the execution, except on system parameters and beside **Runtime override**.
- A value redacted by a later refresh disappears, including expanded text.
- Values and paths stay out of the URL, browser history and storage.

### History tab

- The History tab shows every creation date for the execution's exact folder, project and entry package, independently of the Overview's dates. All known statuses are selected. **Custom…** applies when you press Done, click outside or tab out. While a read is under way Done does nothing; a click outside or tabbing out applies the choice after it. Escape cancels, and an empty status choice is refused. **Reset** appears when the applied statuses match none of the presets; it selects all statuses.
- An estimate is the mean duration of up to five visible successful runs of that package, the latest to end among those that ended no later than this one started; "avg of N" is their number, and an ended row shows how far its duration is from it when both are known. There is none without a start or an earlier run to use, when the mean is zero, or when the estimated end is out of range. It can change as visibility or retention changes, and active elapsed time is always labelled "elapsed". A running row past its estimate is marked in amber, as in the Overview.
- History opens newest first by execution ID. Every column header except **Estimate** orders by its column (**Status** by its code); the first press puts the newest, latest or longest first (**Status** the lowest code) and a second press reverses it. Missing starts, ends and durations come last in either direction, and rows that tie go by execution ID. The History page orders the same way, and its links keep the order.

### Return to the Overview

- **Overview** opens the validated Overview selection at page one as a new visit, with automatic refresh on.
- Browser Back also starts the Overview at page one, with the pause saved on that history entry.

## History page

- **Match.** It chooses exact folder, project and package names or explicit SQL LIKE patterns (`*` or `%` any text, `_` one character, `[abc]` a set).
- **Drafts.** Typed names, chosen suggestions and the × buttons change only the draft; **Load history** applies them.
- **Scope.** The page covers all creation dates. Refresh keeps the current page. Pause, backoff and stops follow the Overview's rules: a temporary failure keeps the previous rows, labelled, and denied access clears them.
- **Unscoped links.** A link that names no folder, project or package (such as `?&`), an exact link without all three names, or an invalid link, shows an empty Exact form. It reads nothing, even on **Load history**, until valid names or patterns are entered. An older link that omits `match` and names only some fields, such as `?folder=Sales`, keeps LIKE with `*` for the others.
- **Suggestions.** In Exact mode the fields suggest catalog names that contain the typed text, in any letter case, five at a time. **Search more** reads further through the catalog when the names read so far hold no more matches. Project names need the folder, and package names need the folder and project. Packages come from the project's current deployed version. LIKE mode has no suggestions.
- **Estimates.** Each row's estimate uses only that exact package's earlier visible successes.
- **Chart.** It plots the loaded page in creation order, whatever the table's order. Dashed marks are estimates, a red mark under the baseline is a failed run or an unexpected end, however short, a circle is an actual duration of zero, and an execution without an actual duration, such as a running one, has neither bar nor circle but can have an estimate. Hover over or focus an execution for its values (a running one can show its elapsed time), move with Left, Right, Home and End, and open the execution with Enter or a double click. Active elapsed time is never plotted as a duration. If the page has no actual duration or estimate at all, the chart shows only the red marks, without a time scale; if it has no failed run either, there is no plot. A page without executions has no chart, and **Chart** works again when there are rows.
- **← History.** An execution opened from History shows it at the start of the breadcrumb row; it returns to the same selection at page one.

## Links from the legacy dashboard

Supported legacy pages have an **Open in new dashboard** link. It adds the single query pair `native=1` to the old URL, which redirects to the native Overview, execution or event/value tab, keeping any mount prefix. For example, `/folder/Finance/project/Load/status/failed?native=1` opens `/app/?folder=Finance&project=Load&status=4`. Plain legacy URLs still open the old pages. Do not combine the marker with other query parameters: legacy filter, search and sort queries are not native filters.

Legacy history bookmarks convert to `/app/history` in LIKE mode, keeping `%`, `_`, bracket patterns and `*` as `%`. Their status part was always ignored, so converted bookmarks select Running and Succeeded (2/7). Ambiguous overview patterns show **Native view unavailable** with explicit legacy and native choices. Links for names containing slashes use the `/legacy/overview` or `/legacy/history` aliases, which accept only their documented selectors and `native=1`. Events and values still follow the native capability switches, with no automatic fallback to the legacy pages. [The bookmark mapping](legacy.md#bookmark-mapping) lists the restrictions; the default homepage remains legacy.

## Remaining checks

The checks still open on the real machine are in [the next run in the real environment](ACCEPTANCE.md#next-run-in-the-real-environment), with their status in [progress](PROGRESS.md#browser-gates). Deployed, reader, browser and cutover acceptance remain gated, and none of this permits retiring the legacy pages.
