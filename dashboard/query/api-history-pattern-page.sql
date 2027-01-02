SET NOCOUNT ON;
DECLARE @folder nvarchar(512) = ?, @project nvarchar(512) = ?, @package nvarchar(512) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?,
        -- Zero is an internal first-page marker; execution IDs remain positive.
        @take int = ?, @upper bigint = ?, @last bigint = NULLIF(?, 0), @descending bit = ?,
        -- The continuation key, bound without NULLs: a time ('' when unused), a number (0 when unused, so a key is
        -- compared only while its NULL flag is clear: a zero duration must not match a missing one) and the NULL flag.
        @order tinyint = ?, @last_time datetimeoffset(7) = CONVERT(datetimeoffset(7), NULLIF(?, N'')),
        @last_number bigint = ?, @last_null bit = ?;
-- @order: 0 execution ID, 1 created, 2 started, 3 ended, 4 duration, 5 status.
DECLARE @sees_all bit = CASE WHEN IS_SRVROLEMEMBER(N'sysadmin') = 1 OR IS_MEMBER(N'ssis_admin') = 1
                              OR IS_MEMBER(N'ssis_logreader') = 1 THEN 1 ELSE 0 END,
        @any bit = 1, @all bigint = 9223372036854775807, @six bigint = 6;

-- The bounded page in its order (position), with the values it was ordered by: status and times are live, so the
-- page returns these rather than a later read's.
CREATE TABLE #history_page (
    position int IDENTITY(1, 1) NOT NULL, execution_id bigint NOT NULL PRIMARY KEY, status int NULL,
    created_time datetimeoffset(7) NULL, start_time datetimeoffset(7) NULL, end_time datetimeoffset(7) NULL);
-- The reads of the view are written as api-history-page.sql explains.
-- Fixed ID orders keep the range usable without sorting a whole named scope. Every other order reads the scope's
-- executions once and keeps the page in a top-N sort (no catalog index covers these keys). Missing keys sort last in
-- either direction; the ID breaks ties in the order's direction. A duration is in 100-ns ticks (whole seconds plus
-- fractional ticks, so no nanosecond BIGINT overflow), NULL without both times or for an end before its start, as
-- the API reports it; DATEDIFF and the comparisons use UTC, so no offset conversion is needed.
IF @order = 0
BEGIN
    IF @descending = 1
    BEGIN
        SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time
        INTO #newest_first
        FROM catalog.executions AS e
        WHERE (@folder IS NULL OR e.folder_name LIKE @folder) AND (@project IS NULL OR e.project_name LIKE @project)
          AND (@package IS NULL OR e.package_name LIKE @package)
          AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
          AND (@upper IS NULL OR e.execution_id <= CASE WHEN @last IS NULL THEN @upper ELSE @last - 1 END)
        ORDER BY e.execution_id DESC
        OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@take = 500,
                @folder = NULL, @project = NULL, @package = NULL, @s1 = NULL, @upper = NULL));
        INSERT #history_page (execution_id, status, created_time, start_time, end_time)
        SELECT execution_id, status, created_time, start_time, end_time FROM #newest_first ORDER BY execution_id DESC;
    END
    ELSE
    BEGIN
        SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time
        INTO #oldest_first
        FROM catalog.executions AS e
        WHERE (@folder IS NULL OR e.folder_name LIKE @folder) AND (@project IS NULL OR e.project_name LIKE @project)
          AND (@package IS NULL OR e.package_name LIKE @package)
          AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
          AND (@upper IS NULL OR (e.execution_id <= @upper AND e.execution_id > ISNULL(@last, CONVERT(bigint, 0))))
        ORDER BY e.execution_id ASC
        OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@take = 500,
                @folder = NULL, @project = NULL, @package = NULL, @s1 = NULL, @upper = NULL));
        INSERT #history_page (execution_id, status, created_time, start_time, end_time)
        SELECT execution_id, status, created_time, start_time, end_time FROM #oldest_first ORDER BY execution_id ASC;
    END
END
ELSE IF @sees_all = 0
BEGIN
    -- Every other order of such a reader in one statement, compiled for the order at hand: with the order as a constant the
    -- rows are sorted before their rights are tested, and the read ends with the page (0.2 in place of 1.2 s at 20,000 with
    -- every right; with few rights it passes many rows first).
    SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time,
           ROW_NUMBER() OVER (
               ORDER BY k.missing, CASE WHEN @descending = 0 THEN k.time END ASC, CASE WHEN @descending = 1 THEN k.time END DESC,
                        CASE WHEN @descending = 0 THEN k.number END ASC, CASE WHEN @descending = 1 THEN k.number END DESC,
                        CASE WHEN @descending = 0 THEN e.execution_id END ASC,
                        CASE WHEN @descending = 1 THEN e.execution_id END DESC) AS position
    INTO #sorted
    FROM catalog.executions AS e
    CROSS APPLY (SELECT CASE @order WHEN 1 THEN e.created_time WHEN 2 THEN e.start_time WHEN 3 THEN e.end_time END AS time,
                        CASE WHEN @order = 5 THEN CONVERT(bigint, e.status)
                             WHEN @order = 4 AND e.end_time >= e.start_time
                                 THEN DATEDIFF_BIG(second, e.start_time, e.end_time) * CONVERT(bigint, 10000000)
                                      + (DATEPART(nanosecond, e.end_time) - DATEPART(nanosecond, e.start_time)) / 100
                        END AS number) AS v
    CROSS APPLY (SELECT v.time, v.number, CASE WHEN v.time IS NULL AND v.number IS NULL THEN 1 ELSE 0 END AS missing) AS k
    WHERE (@folder IS NULL OR e.folder_name LIKE @folder) AND (@project IS NULL OR e.project_name LIKE @project)
      AND (@package IS NULL OR e.package_name LIKE @package)
      AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
      AND (@upper IS NULL OR e.execution_id <= @upper)
      AND (@last IS NULL OR k.missing > @last_null
           OR (@last_null = 0 AND ((@descending = 0 AND (k.time > @last_time OR k.number > @last_number))
                                   OR (@descending = 1 AND (k.time < @last_time OR k.number < @last_number))))
           OR (k.missing = @last_null AND (k.missing = 1 OR k.time = @last_time OR k.number = @last_number)
               AND ((@descending = 0 AND e.execution_id > @last) OR (@descending = 1 AND e.execution_id < @last))))
    ORDER BY position
    OPTION (RECOMPILE, FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@take = 50,
            @folder = NULL, @project = NULL, @package = NULL, @s1 = NULL, @upper = NULL));
    INSERT #history_page (execution_id, status, created_time, start_time, end_time)
    SELECT execution_id, status, created_time, start_time, end_time FROM #sorted ORDER BY position;
END
ELSE IF @order <= 3
BEGIN
    IF @descending = 0
        INSERT #history_page (execution_id, status, created_time, start_time, end_time)
        SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time
        FROM catalog.executions AS e
        CROSS APPLY (SELECT CASE @order WHEN 1 THEN e.created_time WHEN 2 THEN e.start_time ELSE e.end_time END
                            AS value) AS k
        WHERE e.folder_name LIKE @folder AND e.project_name LIKE @project AND e.package_name LIKE @package
          AND e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9) AND e.execution_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value > @last_time))
               OR (((@last_null = 1 AND k.value IS NULL) OR (@last_null = 0 AND k.value = @last_time)) AND e.execution_id > @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value ASC, e.execution_id ASC;
    ELSE
        INSERT #history_page (execution_id, status, created_time, start_time, end_time)
        SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time
        FROM catalog.executions AS e
        CROSS APPLY (SELECT CASE @order WHEN 1 THEN e.created_time WHEN 2 THEN e.start_time ELSE e.end_time END
                            AS value) AS k
        WHERE e.folder_name LIKE @folder AND e.project_name LIKE @project AND e.package_name LIKE @package
          AND e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9) AND e.execution_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value < @last_time))
               OR (((@last_null = 1 AND k.value IS NULL) OR (@last_null = 0 AND k.value = @last_time)) AND e.execution_id < @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value DESC, e.execution_id DESC;
END
ELSE
BEGIN
    IF @descending = 0
        INSERT #history_page (execution_id, status, created_time, start_time, end_time)
        SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time
        FROM catalog.executions AS e
        CROSS APPLY (SELECT CASE WHEN @order = 5 THEN CONVERT(bigint, e.status)
                                 WHEN e.end_time >= e.start_time THEN DATEDIFF_BIG(second, e.start_time, e.end_time)
                                      * CONVERT(bigint, 10000000)
                                      + (DATEPART(nanosecond, e.end_time) - DATEPART(nanosecond, e.start_time)) / 100
                            END AS value) AS k
        WHERE e.folder_name LIKE @folder AND e.project_name LIKE @project AND e.package_name LIKE @package
          AND e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9) AND e.execution_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value > @last_number))
               OR (((@last_null = 1 AND k.value IS NULL) OR (@last_null = 0 AND k.value = @last_number)) AND e.execution_id > @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value ASC, e.execution_id ASC;
    ELSE
        INSERT #history_page (execution_id, status, created_time, start_time, end_time)
        SELECT TOP (@take) e.execution_id, e.status, e.created_time, e.start_time, e.end_time
        FROM catalog.executions AS e
        CROSS APPLY (SELECT CASE WHEN @order = 5 THEN CONVERT(bigint, e.status)
                                 WHEN e.end_time >= e.start_time THEN DATEDIFF_BIG(second, e.start_time, e.end_time)
                                      * CONVERT(bigint, 10000000)
                                      + (DATEPART(nanosecond, e.end_time) - DATEPART(nanosecond, e.start_time)) / 100
                            END AS value) AS k
        WHERE e.folder_name LIKE @folder AND e.project_name LIKE @project AND e.package_name LIKE @package
          AND e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9) AND e.execution_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value < @last_number))
               OR (((@last_null = 1 AND k.value IS NULL) OR (@last_null = 0 AND k.value = @last_number)) AND e.execution_id < @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value DESC, e.execution_id DESC;
END;

-- Aggregate once for the selected IDs, independently of logging/metadata joins.
-- Look up each page row's messages by key. Without LOOP JOIN a merge join could scan internal.event_messages from
-- its first row once per page row, so the cost followed the catalog's whole message volume; loops rule out that
-- shape but not every scan. The pre-created table lets the next statement reuse its plan. See
-- docs/ACCEPTANCE.md, event-count SQL study.
CREATE TABLE #history_counts (execution_id bigint NOT NULL PRIMARY KEY, warning_count bigint, error_count bigint);
INSERT INTO #history_counts (execution_id, warning_count, error_count)
SELECT p.execution_id,
       SUM(CASE WHEN m.event_name = N'OnWarning' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS warning_count,
       SUM(CASE WHEN m.event_name = N'OnError' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS error_count
FROM #history_page AS p
LEFT JOIN catalog.event_messages AS m
    ON m.operation_id = p.execution_id AND m.event_name IN (N'OnWarning', N'OnError')
GROUP BY p.execution_id
OPTION (FORCE ORDER, LOOP JOIN);

-- The public execution view rechecks visibility after candidate selection, one page row at a time: as a plain join the
-- view checked a per-grant reader's permission on every execution there is. TOP (1) keeps the lookup per row;
-- the ID is unique.
SELECT p.execution_id, e.folder_name, e.project_name, e.package_name, e.project_lsn,
       e.environment_folder_name, e.environment_name, p.status,
       p.created_time AS created_at, p.start_time AS started_at, p.end_time AS ended_at,
       c.warning_count, c.error_count, logging.logging_level, logging.logging_rows
INTO #history_rows
FROM #history_page AS p
CROSS APPLY (SELECT TOP (1) v.folder_name, v.project_name, v.package_name, v.project_lsn,
                    v.environment_folder_name, v.environment_name
             FROM catalog.executions AS v WHERE v.execution_id = p.execution_id) AS e
JOIN #history_counts AS c ON c.execution_id = p.execution_id
OUTER APPLY (
    -- Keep unrelated user strings outside an eagerly evaluated conversion.
    SELECT COUNT_BIG(*) AS logging_rows,
           MAX(CONVERT(int, CASE WHEN v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL'
                                 THEN v.parameter_value END)) AS logging_level
    FROM catalog.execution_parameter_values AS v
    WHERE v.execution_id = p.execution_id AND v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL'
) AS logging;

-- Only packages represented in the bounded page need prior-success samples.
-- A small integer key avoids indexing potentially >900-byte package names.
SELECT IDENTITY(int, 1, 1) AS scope_id, folder_name, project_name, package_name,
       MIN(started_at) AS earliest_start, MAX(started_at) AS latest_start
INTO #history_scopes
FROM #history_rows
GROUP BY folder_name, project_name, package_name;
CREATE UNIQUE CLUSTERED INDEX IX_history_scope ON #history_scopes (scope_id);

CREATE TABLE #history_successes (
    scope_id int NOT NULL, execution_id bigint NOT NULL,
    start_time datetimeoffset(7) NOT NULL, end_time datetimeoffset(7) NOT NULL);
IF @sees_all = 1
BEGIN
    -- Read candidates once across page scopes. Retain the page's own start span
    -- plus six earlier successes per exact identity (one may be the target itself).
    -- Ranking timestamps avoids rescanning the catalog for each package's floor. Every order reads them from the view,
    -- unlike the exact form's sorted orders: LIKE keeps trailing spaces significant, so the matched scope can miss
    -- spellings that SQL equality makes the same package, and their successes are samples too.
    WITH candidates AS (
        SELECT g.scope_id, e.execution_id, e.start_time, e.end_time, g.earliest_start,
               ROW_NUMBER() OVER (
                   PARTITION BY g.scope_id, CASE WHEN e.end_time <= g.earliest_start THEN 0 ELSE 1 END
                   ORDER BY e.end_time DESC, e.execution_id DESC
               ) AS candidate_rank
        FROM catalog.executions AS e
        JOIN #history_scopes AS g
          ON e.folder_name = g.folder_name AND e.project_name = g.project_name AND e.package_name = g.package_name
        WHERE e.status = 7 AND e.start_time IS NOT NULL
          AND e.end_time >= e.start_time AND e.end_time <= g.latest_start
    )
    INSERT #history_successes (scope_id, execution_id, start_time, end_time)
    SELECT scope_id, execution_id, start_time, end_time
    FROM candidates
    WHERE end_time > earliest_start OR candidate_rank <= 6;
END
ELSE
BEGIN
    -- The ranking above needs the right to every success of these packages. Read package by package, the newest earlier ones
    -- are tested until six are found, and those between the page's own starts (with every right, a whole page took 0.8 in
    -- place of 12.6 s at 20,000 executions).
    SELECT g.scope_id, s.execution_id, s.start_time, s.end_time
    INTO #prior
    FROM #history_scopes AS g
    CROSS APPLY (
        SELECT TOP (@six) e.execution_id, e.start_time, e.end_time
        FROM catalog.executions AS e
        WHERE (@any IS NULL OR (e.folder_name = g.folder_name AND e.project_name = g.project_name AND e.package_name = g.package_name))
          AND (@any IS NULL OR (e.status = 7 AND e.start_time IS NOT NULL AND e.end_time >= e.start_time))
          AND e.end_time <= g.earliest_start
        ORDER BY e.end_time DESC, e.execution_id DESC
    ) AS s
    OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@six = 6, @any = NULL));
    SELECT g.scope_id, s.execution_id, s.start_time, s.end_time
    INTO #between
    FROM #history_scopes AS g
    CROSS APPLY (
        SELECT TOP (@all) e.execution_id, e.start_time, e.end_time
        FROM catalog.executions AS e
        WHERE (@any IS NULL OR (e.folder_name = g.folder_name AND e.project_name = g.project_name AND e.package_name = g.package_name))
          AND (@any IS NULL OR (e.status = 7 AND e.start_time IS NOT NULL AND e.end_time >= e.start_time))
          AND e.end_time > g.earliest_start AND e.end_time <= g.latest_start
    ) AS s
    WHERE g.latest_start > g.earliest_start
    OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@all = 50, @any = NULL));
    INSERT #history_successes (scope_id, execution_id, start_time, end_time)
    SELECT scope_id, execution_id, start_time, end_time FROM #prior
    UNION ALL
    SELECT scope_id, execution_id, start_time, end_time FROM #between;
END;
CREATE UNIQUE CLUSTERED INDEX IX_history_success_end
    ON #history_successes (scope_id, end_time DESC, execution_id DESC);

-- Sample only for the bounded page, independently of its status/ID fence.
-- Decimal totals avoid BIGINT overflow across five long durations; splitting
-- whole seconds and fractions also avoids DATEDIFF_BIG(nanosecond) overflow.
SELECT r.*, estimate.estimate_sample_count, estimate.estimate_total_ticks
FROM #history_rows AS r
JOIN #history_page AS p ON p.execution_id = r.execution_id
JOIN #history_scopes AS g
  ON g.folder_name = r.folder_name AND g.project_name = r.project_name AND g.package_name = r.package_name
OUTER APPLY (
    SELECT COUNT_BIG(*) AS estimate_sample_count,
           SUM(CONVERT(decimal(38, 0), DATEDIFF_BIG(second, s.start_time, s.end_time)) * 10000000
               + (DATEPART(nanosecond, s.end_time) - DATEPART(nanosecond, s.start_time)) / 100) AS estimate_total_ticks
    FROM (
        SELECT TOP (5) e.start_time, e.end_time
        FROM #history_successes AS e
        WHERE e.scope_id = g.scope_id AND e.execution_id <> r.execution_id AND e.end_time <= r.started_at
        ORDER BY e.end_time DESC, e.execution_id DESC
    ) AS s
) AS estimate
ORDER BY p.position;
