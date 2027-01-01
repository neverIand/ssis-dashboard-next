SET NOCOUNT ON;
DECLARE @from datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @to datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @folder nvarchar(128) = ?, @project nvarchar(128) = ?, @package nvarchar(260) = ?,
        @folder_pattern nvarchar(1024) = ?, @project_pattern nvarchar(1024) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?,
        @take int = ?, @upper bigint = ?, @last bigint = ?, @descending bit = ?,
        @sort nvarchar(40) = ?, @last_null1 bit = ?, @last_number bigint = ?,
        @last_time datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @last_text1 nvarchar(260) = ?, @last_null2 bit = ?, @last_text2 nvarchar(128) = ?;
-- Only global sort keys and reusable counts cross the cohort boundary.
-- UTC seconds plus fractional ticks preserve 100-ns precision without the
-- nanosecond BIGINT overflow of long durations. Missing times keep a NULL key, and so does an end before its
-- start: the API reports that duration as NULL, and the row sorts with the other NULLs.
-- For a reader who does not see all, the view tests the right to each execution, and the plan of the first statement
-- took 27 s at 100,000 executions. The second has the plan that api-metrics-packages.sql explains.
DECLARE @sees_all bit = CASE WHEN IS_SRVROLEMEMBER(N'sysadmin') = 1 OR IS_MEMBER(N'ssis_admin') = 1
                              OR IS_MEMBER(N'ssis_logreader') = 1 THEN 1 ELSE 0 END, @all bigint = 9223372036854775807;
CREATE TABLE #execution_cohort (
 execution_id bigint NOT NULL, logging_level int NULL, logging_rows bigint NOT NULL, duration_ticks bigint NULL,
 warning_count bigint NULL, error_count bigint NULL);
IF @sees_all = 1
 INSERT #execution_cohort
SELECT e.execution_id, CAST(NULL AS int) AS logging_level, CONVERT(bigint, 0) AS logging_rows,
       CASE WHEN @sort = N'duration_seconds' AND t.ended >= t.started THEN
           DATEDIFF_BIG(second, t.started, t.ended) * CONVERT(bigint, 10000000)
           + (DATEPART(nanosecond, t.ended) - DATEPART(nanosecond, t.started)) / 100
       END AS duration_ticks,
       CAST(NULL AS bigint) AS warning_count, CAST(NULL AS bigint) AS error_count
FROM catalog.executions AS e
CROSS APPLY (SELECT CONVERT(datetime2(7), SWITCHOFFSET(e.start_time, '+00:00')) AS started,
                    CONVERT(datetime2(7), SWITCHOFFSET(e.end_time, '+00:00')) AS ended) AS t
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
  AND e.execution_id <= @upper;
ELSE
 INSERT #execution_cohort
SELECT TOP (@all) e.execution_id, CAST(NULL AS int) AS logging_level, CONVERT(bigint, 0) AS logging_rows,
       CASE WHEN @sort = N'duration_seconds' AND t.ended >= t.started THEN
           DATEDIFF_BIG(second, t.started, t.ended) * CONVERT(bigint, 10000000)
           + (DATEPART(nanosecond, t.ended) - DATEPART(nanosecond, t.started)) / 100
       END AS duration_ticks,
       CAST(NULL AS bigint) AS warning_count, CAST(NULL AS bigint) AS error_count
FROM catalog.executions AS e
CROSS APPLY (SELECT CONVERT(datetime2(7), SWITCHOFFSET(e.start_time, '+00:00')) AS started,
                    CONVERT(datetime2(7), SWITCHOFFSET(e.end_time, '+00:00')) AS ended) AS t
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
  AND e.execution_id <= @upper
OPTION (FORCE ORDER, LOOP JOIN, RECOMPILE, OPTIMIZE FOR (@all = 500));

-- One value and a row count per execution, as in the detail and History lookups: two system LOGGING_LEVEL
-- rows give one deterministic key here and are rejected by the API when such a row reaches a page.
IF @sort = N'logging_level'
BEGIN
    -- The key lets the grouped lookup merge without a sort or hash; only this sort pays for it.
    CREATE UNIQUE CLUSTERED INDEX cohort_id ON #execution_cohort (execution_id);
    UPDATE c SET logging_level = l.logging_level, logging_rows = l.logging_rows
    FROM #execution_cohort AS c
    INNER JOIN (
        SELECT v.execution_id, COUNT_BIG(*) AS logging_rows,
               MAX(CONVERT(int, CASE WHEN v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL' THEN v.parameter_value END)) AS logging_level
        FROM catalog.execution_parameter_values AS v
        WHERE v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL'
        GROUP BY v.execution_id
    ) AS l ON l.execution_id = c.execution_id;
END;

IF @sort IN (N'warning_count', N'error_count')
BEGIN
    -- No one plan suits every cohort when counting each cohort row's messages. Key lookups cost about three reads
    -- per cohort message. The statement below the ELSE usually scanned the message tables once, reading every
    -- message in the catalog, visible or not; on small cohorts it sometimes scanned them once per cohort row:
    -- seconds, and past the query timeout for a per-grant reader. Lookups run while the cohort holds at most a
    -- third of the visible executions; the count stops once it has found three cohorts' worth. It ignores the
    -- fence and the window, as the scan does: a historical or filtered cohort is small beside newer executions.
    -- The choice changes only the plan, never the rows. Larger cohorts keep the previous statement unchanged:
    -- inserting into a pre-created table there moved a per-grant reader's permission check onto every message
    -- row. See docs/ACCEPTANCE.md, cohort-wide warning/error sorts.
    DECLARE @lookup_limit bigint = 3 * (SELECT COUNT_BIG(*) FROM #execution_cohort), @visible bigint;
    -- Hinted as a reader's page by ID is: with rights on single executions 0.1 instead of 7.5 s at 20,000.
    SELECT @visible = COUNT_BIG(*) FROM (SELECT TOP (@lookup_limit) e.execution_id FROM catalog.executions AS e) AS v
    OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@lookup_limit = 500));
    IF @visible >= @lookup_limit
    BEGIN
        SELECT c.execution_id,
               SUM(CASE WHEN m.event_name = N'OnWarning' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS warning_count,
               SUM(CASE WHEN m.event_name = N'OnError' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS error_count
        INTO #cohort_lookup_counts
        FROM #execution_cohort AS c
        LEFT JOIN catalog.event_messages AS m ON m.operation_id = c.execution_id AND m.event_name IN (N'OnWarning', N'OnError')
        GROUP BY c.execution_id
        OPTION (FORCE ORDER, LOOP JOIN);

        UPDATE c SET warning_count = recorded.warning_count, error_count = recorded.error_count
        FROM #execution_cohort AS c INNER JOIN #cohort_lookup_counts AS recorded ON recorded.execution_id = c.execution_id;
    END
    ELSE
    BEGIN
        SELECT c.execution_id,
               SUM(CASE WHEN m.event_name = N'OnWarning' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS warning_count,
               SUM(CASE WHEN m.event_name = N'OnError' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS error_count
        INTO #execution_counts
        FROM #execution_cohort AS c
        LEFT JOIN catalog.event_messages AS m ON m.operation_id = c.execution_id AND m.event_name IN (N'OnWarning', N'OnError')
        GROUP BY c.execution_id
        OPTION (RECOMPILE, FORCE ORDER);

        UPDATE c SET warning_count = recorded.warning_count, error_count = recorded.error_count
        FROM #execution_cohort AS c INNER JOIN #execution_counts AS recorded ON recorded.execution_id = c.execution_id;
    END;
END;

WITH keyed AS (
    SELECT c.*,
           CASE @sort WHEN N'logging_level' THEN logging_level
                WHEN N'duration_seconds' THEN duration_ticks WHEN N'warning_count' THEN warning_count
                WHEN N'error_count' THEN error_count END AS sort_number
    FROM #execution_cohort AS c
), ranked AS (
    SELECT k.*,
           CASE WHEN sort_number IS NULL THEN 1 ELSE 0 END AS sort_null1
    FROM keyed AS k
)
SELECT TOP (@take) r.* INTO #execution_page
FROM ranked AS r
WHERE @last IS NULL OR sort_null1 > @last_null1
   OR (sort_null1 = @last_null1 AND (
       (@descending = 0 AND sort_number > @last_number)
       OR (@descending = 1 AND sort_number < @last_number)
       OR ((sort_number = @last_number OR @last_null1 = 1)
           AND ((@descending = 0 AND execution_id > @last)
                OR (@descending = 1 AND execution_id < @last)))))
ORDER BY sort_null1 ASC,
         CASE WHEN @descending = 0 THEN sort_number END ASC, CASE WHEN @descending = 1 THEN sort_number END DESC,
         CASE WHEN @descending = 0 THEN execution_id END ASC, CASE WHEN @descending = 1 THEN execution_id END DESC
-- No RECOMPILE, as in the ordinary page (user decision, 15 November 2026; measurements in docs/ACCEPTANCE.md).
;

-- Fetch remaining metrics only for the bounded page. FORCE ORDER keeps the
-- selected IDs ahead of the public event view's permission expansion.
IF @sort NOT IN (N'warning_count', N'error_count')
BEGIN
    -- Look up each page row's messages by key. Without LOOP JOIN a merge join scanned internal.event_messages from its
    -- first row once per page row, so the cost followed the catalog's whole message volume; loops rule out that shape
    -- but not every scan. The plan is now reused instead of recompiled (warm local requests compiled nothing), and the
    -- pre-created table lets the next statement reuse its plan too. See docs/ACCEPTANCE.md, event-count SQL study.
    CREATE TABLE #page_counts (execution_id bigint NOT NULL PRIMARY KEY, warning_count bigint, error_count bigint);
    INSERT INTO #page_counts (execution_id, warning_count, error_count)
    SELECT p.execution_id,
           SUM(CASE WHEN m.event_name = N'OnWarning' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS warning_count,
           SUM(CASE WHEN m.event_name = N'OnError' THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END) AS error_count
    FROM #execution_page AS p
    LEFT JOIN catalog.event_messages AS m ON m.operation_id = p.execution_id AND m.event_name IN (N'OnWarning', N'OnError')
    GROUP BY p.execution_id
    OPTION (FORCE ORDER, LOOP JOIN);

    UPDATE p SET warning_count = recorded.warning_count, error_count = recorded.error_count
    FROM #execution_page AS p INNER JOIN #page_counts AS recorded ON recorded.execution_id = p.execution_id;
END;

-- By page row, as the ID page does: the whole view's aggregation checked a per-grant reader's permission on every execution.
IF @sort <> N'logging_level'
    UPDATE p SET logging_level = l.logging_level, logging_rows = l.logging_rows
    FROM #execution_page AS p
    CROSS APPLY (
        SELECT COUNT_BIG(*) AS logging_rows,
               MAX(CONVERT(int, CASE WHEN v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL' THEN v.parameter_value END)) AS logging_level
        FROM catalog.execution_parameter_values AS v
        WHERE v.execution_id = p.execution_id AND v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL'
    ) AS l;

-- Recheck public execution visibility when fetching page metadata, one page row at a time: as a plain join the view
-- checked a per-grant reader's permission on every execution there is. TOP (1) keeps the lookup per row.
SELECT p.*, e.folder_name, e.project_name, e.package_name, e.project_lsn,
       e.environment_folder_name, e.environment_name, e.status,
       e.created_time AS created_at, e.start_time AS started_at, e.end_time AS ended_at
FROM #execution_page AS p
CROSS APPLY (SELECT TOP (1) v.folder_name, v.project_name, v.package_name, v.project_lsn, v.environment_folder_name,
                    v.environment_name, v.status, v.created_time, v.start_time, v.end_time
             FROM catalog.executions AS v WHERE v.execution_id = p.execution_id) AS e
ORDER BY sort_null1 ASC,
         CASE WHEN @descending = 0 THEN sort_number END ASC, CASE WHEN @descending = 1 THEN sort_number END DESC,
         CASE WHEN @descending = 0 THEN p.execution_id END ASC, CASE WHEN @descending = 1 THEN p.execution_id END DESC;
