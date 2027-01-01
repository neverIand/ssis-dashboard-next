SET NOCOUNT ON;
DECLARE @from datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @to datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @folder nvarchar(128) = ?, @project nvarchar(128) = ?, @package nvarchar(260) = ?,
        @folder_pattern nvarchar(1024) = ?, @project_pattern nvarchar(1024) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?,
        @take int = ?, @skip int = ?, @sort nvarchar(40) = ?, @descending bit = ?, @all bigint = 9223372036854775807;

-- The executions of the period, from one read of the view, which is nearly all the time: about 25 us for each of them. Sort,
-- page and status filter work on the small table of packages, so they cost nothing.
-- For a reader who does not see all, the catalog's view tests the right to each execution, and its plan decides the time:
-- as planned by default it looks up the accounts of the database again for each one; joined as written and with loops it
-- reads them once, in a fifth of the time. Two plans beside that one are far slower: planned for many rows it copies the
-- whole permission table first, for a few it reads all operations again for each one. TOP (@all), which leaves nothing out,
-- is therefore planned for 500 rows, a number that was right from 2,000 to 100,000 executions (100 and 2,000 were not).
-- RECOMPILE plans for the period and names at hand: without it 24 hours took 1.4 instead of 0.3 s in a catalog of 20,000.
-- A GROUP BY in the same statement undoes the row goal. Who sees all, by the test that the views make, gets the plain text,
-- two to four times faster for the period at 100,000. Measured on 1 January 2027 (docs/ACCEPTANCE.md, packages view).
DECLARE @sees_all bit = CASE WHEN IS_SRVROLEMEMBER(N'sysadmin') = 1 OR IS_MEMBER(N'ssis_admin') = 1
                              OR IS_MEMBER(N'ssis_logreader') = 1 THEN 1 ELSE 0 END;
CREATE TABLE #runs (
 execution_id bigint NOT NULL PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT, status int NOT NULL);
IF @sees_all = 1
 INSERT #runs
SELECT e.execution_id, e.folder_name, e.project_name, e.package_name, e.status
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~');
ELSE
 INSERT #runs
SELECT TOP (@all) e.execution_id, e.folder_name, e.project_name, e.package_name, e.status
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
OPTION (FORCE ORDER, LOOP JOIN, RECOMPILE, OPTIMIZE FOR (@all = 500));

CREATE TABLE #packages (
 last_id bigint NOT NULL PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT,
 run_count bigint NOT NULL, failed_count bigint NOT NULL, last_failed_id bigint NULL);
INSERT #packages
SELECT MAX(r.execution_id), r.folder_name, r.project_name, r.package_name, COUNT_BIG(*),
       SUM(CASE WHEN r.status IN (4, 6) THEN CONVERT(bigint, 1) ELSE CONVERT(bigint, 0) END),
       MAX(CASE WHEN r.status IN (4, 6) THEN r.execution_id END)
FROM #runs AS r GROUP BY r.folder_name, r.project_name, r.package_name;

-- The status and times of each last run, one lookup by key for each package. A run that failed since the read above counts
-- as failed, so that a row never shows a failed run beside a count of none.
CREATE TABLE #rows (
 last_id bigint NOT NULL PRIMARY KEY, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT,
 run_count bigint NOT NULL, failed_count bigint NOT NULL, last_failed_id bigint NULL, status int NOT NULL,
 created_at datetimeoffset(7), started_at datetimeoffset(7), ended_at datetimeoffset(7));
INSERT #rows
SELECT p.last_id, p.folder_name, p.project_name, p.package_name, p.run_count,
       p.failed_count + CASE WHEN v.status IN (4, 6) AND ISNULL(p.last_failed_id, 0) <> p.last_id THEN 1 ELSE 0 END,
       CASE WHEN v.status IN (4, 6) THEN p.last_id ELSE p.last_failed_id END,
       v.status, v.created_time, v.start_time, v.end_time
FROM #packages AS p
CROSS APPLY (SELECT TOP (1) e.status, e.created_time, e.start_time, e.end_time
             FROM catalog.executions AS e WHERE e.execution_id = p.last_id) AS v
OPTION (FORCE ORDER, LOOP JOIN);

-- The cards count every package by its last run, whatever the status filter.
SELECT r.status AS status_code, COUNT_BIG(*) AS package_count FROM #rows AS r GROUP BY r.status;

-- The sort key of a status is its need for a look: failed or ended unexpectedly, the others, running, succeeded.
-- Rows that tie follow by their last run, newest first, in either direction.
CREATE TABLE #page (position bigint NOT NULL PRIMARY KEY, last_id bigint NOT NULL);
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
        WHEN N'last_run' THEN r.last_id WHEN N'run_count' THEN r.run_count WHEN N'failed_count' THEN r.failed_count
        WHEN N'duration_seconds' THEN CASE WHEN r.ended_at >= r.started_at THEN
            DATEDIFF_BIG(second, r.started_at, r.ended_at) * CONVERT(bigint, 10000000)
            + (DATEPART(nanosecond, r.ended_at) - DATEPART(nanosecond, r.started_at)) / 100 END END AS value) AS k
    WHERE @s1 IS NULL OR r.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9)
) AS x
WHERE x.position > @skip AND x.position <= @skip + @take;

-- The time of the last failed run, when it is not the last run itself.
SELECT r.*, COALESCE(f.created_time, CASE WHEN r.last_failed_id = r.last_id THEN r.created_at END) AS last_failed_created_at
FROM #page AS p
JOIN #rows AS r ON r.last_id = p.last_id
OUTER APPLY (SELECT TOP (1) e.created_time FROM catalog.executions AS e
             WHERE e.execution_id = r.last_failed_id AND r.last_failed_id <> r.last_id) AS f
ORDER BY p.position
OPTION (FORCE ORDER, LOOP JOIN);
