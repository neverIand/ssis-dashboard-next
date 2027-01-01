SET NOCOUNT ON;
DECLARE @from datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @to datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @folder nvarchar(128) = ?, @project nvarchar(128) = ?, @package nvarchar(260) = ?,
        @folder_pattern nvarchar(1024) = ?, @project_pattern nvarchar(1024) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?,
        @take int = ?, @skip int = ?, @sort nvarchar(40) = ?, @descending bit = ?,
        -- The last runs of the rows to complete; NULL selects a page of the packages without a run in the period.
        @targets xml = CONVERT(xml, ?), @newest int = ?, @all bigint = 9223372036854775807;

-- What needs runs from before the period: each package's latest runs, its typical duration, and the packages that have a run
-- but none in the period. The newest @newest executions before the period's end are read, and always the whole period, so no
-- more history than that is read, however large the catalog. All else comes from that one table.
-- Why the view is read in two forms, and the hints: see api-metrics-packages.sql. A reader who does not see all gets the
-- newest @newest IDs up to the last run that they see, and not as many visible runs: with rights on a few runs the search
-- for those would test the right to every execution of the catalog. Finding that last run still does so for a reader who sees
-- only old runs or none (about 1 s at 100,000). The read of those IDs keeps one plan, for the values of all executions, as with
-- old statistics a new plan for each call was far slower (4.8 against 1.8 s).
DECLARE @sees_all bit = CASE WHEN IS_SRVROLEMEMBER(N'sysadmin') = 1 OR IS_MEMBER(N'ssis_admin') = 1
                              OR IS_MEMBER(N'ssis_logreader') = 1 THEN 1 ELSE 0 END, @floor bigint;
CREATE TABLE #runs (
 execution_id bigint NOT NULL PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT,
 status int NOT NULL, created_at datetimeoffset(7), started_at datetimeoffset(7), ended_at datetimeoffset(7));
IF @sees_all = 1
BEGIN
    INSERT #runs
    SELECT TOP (@newest) e.execution_id, e.folder_name, e.project_name, e.package_name, e.status, e.created_time, e.start_time, e.end_time
    FROM catalog.executions AS e WHERE e.created_time < @to ORDER BY e.execution_id DESC;
    SET @floor = (SELECT MIN(r.execution_id) FROM #runs AS r);
    -- The rest of a period that holds more than those.
    INSERT #runs
    SELECT e.execution_id, e.folder_name, e.project_name, e.package_name, e.status, e.created_time, e.start_time, e.end_time
    FROM catalog.executions AS e WHERE e.created_time >= @from AND e.created_time < @to AND e.execution_id < @floor;
END;
ELSE
BEGIN
    DECLARE @one bigint = 1;
    SELECT TOP (@one) @floor = e.execution_id - @newest + 1 FROM catalog.executions AS e WHERE e.created_time < @to
    ORDER BY e.execution_id DESC OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@one = 500, @to = '9999-12-31'));
    INSERT #runs
    SELECT TOP (@all) e.execution_id, e.folder_name, e.project_name, e.package_name, e.status, e.created_time, e.start_time, e.end_time
    FROM catalog.executions AS e WHERE e.created_time < @to AND e.execution_id >= @floor
    OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@all = 500, @to = '9999-12-31', @floor = 0));
    INSERT #runs
    SELECT TOP (@all) e.execution_id, e.folder_name, e.project_name, e.package_name, e.status, e.created_time, e.start_time, e.end_time
    FROM catalog.executions AS e WHERE e.created_time >= @from AND e.created_time < @to AND e.execution_id < @floor
    OPTION (FORCE ORDER, LOOP JOIN, RECOMPILE, OPTIMIZE FOR (@all = 500));
END;

-- One row for each package in scope, with its last run in the period, or before it when the period has none.
CREATE TABLE #rows (
 last_id bigint NOT NULL PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT,
 in_period bit NOT NULL, status int NOT NULL, started_at datetimeoffset(7), ended_at datetimeoffset(7));
INSERT #rows
SELECT g.last_id, g.folder_name, g.project_name, g.package_name, g.in_period, r.status, r.started_at, r.ended_at
FROM (
    SELECT ISNULL(MAX(CASE WHEN r.created_at >= @from THEN r.execution_id END), MAX(r.execution_id)) AS last_id,
           r.folder_name, r.project_name, r.package_name, MAX(CASE WHEN r.created_at >= @from THEN 1 ELSE 0 END) AS in_period
    FROM #runs AS r
    WHERE (@folder IS NULL OR r.folder_name = @folder)
      AND (@project IS NULL OR r.project_name = @project)
      AND (@package IS NULL OR r.package_name = @package)
      AND (@folder_pattern IS NULL OR r.folder_name LIKE @folder_pattern ESCAPE N'~')
      AND (@project_pattern IS NULL OR r.project_name LIKE @project_pattern ESCAPE N'~')
    GROUP BY r.folder_name, r.project_name, r.package_name
) AS g
JOIN #runs AS r ON r.execution_id = g.last_id;

-- A NULL status stands for the packages without a run in the period.
SELECT c.status_code, COUNT_BIG(*) AS package_count
FROM (SELECT CASE WHEN r.in_period = 1 THEN r.status END AS status_code FROM #rows AS r) AS c
GROUP BY c.status_code;

CREATE TABLE #page (position bigint NOT NULL PRIMARY KEY, last_id bigint NOT NULL);
IF @targets IS NOT NULL
 -- One run for each package, the newest of those asked for, as all its runs are gathered below.
 INSERT #page
SELECT ROW_NUMBER() OVER (ORDER BY MAX(r.execution_id) DESC), MAX(r.execution_id)
FROM (SELECT DISTINCT ids.i.value('.', 'bigint') AS last_id FROM @targets.nodes('/t/i') AS ids(i)) AS t
JOIN #runs AS r ON r.execution_id = t.last_id
WHERE (@folder IS NULL OR r.folder_name = @folder)
  AND (@project IS NULL OR r.project_name = @project)
  AND (@package IS NULL OR r.package_name = @package)
  AND (@folder_pattern IS NULL OR r.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR r.project_name LIKE @project_pattern ESCAPE N'~')
GROUP BY r.folder_name, r.project_name, r.package_name;
ELSE
 -- The orders of api-metrics-packages.sql. The counts of the period are all zero here, so those orders are by last run.
 INSERT #page
SELECT x.position, x.last_id
FROM (
    SELECT r.last_id, ROW_NUMBER() OVER (
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END,
                 CASE WHEN @descending = 0 THEN k.value END ASC, CASE WHEN @descending = 1 THEN k.value END DESC,
                 CASE WHEN @sort = N'package_name' AND @descending = 0 THEN r.package_name END ASC,
                 CASE WHEN @sort = N'package_name' AND @descending = 1 THEN r.package_name END DESC,
                 CASE WHEN @sort = N'package_name' AND @descending = 0 THEN r.folder_name END ASC,
                 CASE WHEN @sort = N'package_name' AND @descending = 1 THEN r.folder_name END DESC,
                 CASE WHEN @sort = N'package_name' AND @descending = 0 THEN r.project_name END ASC,
                 CASE WHEN @sort = N'package_name' AND @descending = 1 THEN r.project_name END DESC,
                 r.last_id DESC) AS position
    FROM #rows AS r
    CROSS APPLY (SELECT CASE @sort
        WHEN N'status' THEN CASE WHEN r.status IN (4, 6) THEN 0 WHEN r.status = 2 THEN 2 WHEN r.status = 7 THEN 3 ELSE 1 END
        WHEN N'last_run' THEN r.last_id
        WHEN N'duration_seconds' THEN CASE WHEN r.ended_at >= r.started_at THEN
            DATEDIFF_BIG(second, r.started_at, r.ended_at) * CONVERT(bigint, 10000000)
            + (DATEPART(nanosecond, r.ended_at) - DATEPART(nanosecond, r.started_at)) / 100 END END AS value) AS k
    WHERE r.in_period = 0 AND (@s1 IS NULL OR r.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
) AS x
WHERE x.position > @skip AND x.position <= @skip + @take;

-- Every run of the packages on the page.
CREATE TABLE #near (
 position bigint NOT NULL, execution_id bigint NOT NULL, status int NOT NULL,
 started_at datetimeoffset(7), ended_at datetimeoffset(7), PRIMARY KEY (position, execution_id));
INSERT #near
SELECT p.position, e.execution_id, e.status, e.started_at, e.ended_at
FROM #page AS p
JOIN #runs AS r ON r.execution_id = p.last_id
JOIN #runs AS e ON e.folder_name = r.folder_name AND e.project_name = r.project_name AND e.package_name = r.package_name;

-- The rows, each with its typical duration: the mean of the five latest successes that ended before its last run started,
-- as History estimates it, but from the executions read above. Decimal totals and split seconds avoid overflow.
SELECT r.execution_id AS last_id, r.folder_name, r.project_name, r.package_name, r.status, r.created_at, r.started_at, r.ended_at,
       s.estimate_sample_count, s.estimate_total_ticks
FROM #page AS p
JOIN #runs AS r ON r.execution_id = p.last_id
OUTER APPLY (
    SELECT COUNT_BIG(*) AS estimate_sample_count,
           SUM(CONVERT(decimal(38, 0), DATEDIFF_BIG(second, t.started_at, t.ended_at)) * 10000000
               + (DATEPART(nanosecond, t.ended_at) - DATEPART(nanosecond, t.started_at)) / 100) AS estimate_total_ticks
    FROM (SELECT TOP (5) n.started_at, n.ended_at FROM #near AS n
          WHERE n.position = p.position AND n.status = 7 AND n.ended_at >= n.started_at AND n.ended_at <= r.started_at
            AND n.execution_id <> r.execution_id
          ORDER BY n.ended_at DESC, n.execution_id DESC) AS t
) AS s
ORDER BY p.position;

-- The latest ten runs of each, whatever their date, oldest first.
SELECT x.last_id, x.execution_id, x.status
FROM (SELECT p.position, p.last_id, n.execution_id, n.status,
             ROW_NUMBER() OVER (PARTITION BY p.position ORDER BY n.execution_id DESC) AS place
      FROM #page AS p JOIN #near AS n ON n.position = p.position) AS x
WHERE x.place <= 10 ORDER BY x.position, x.execution_id;
