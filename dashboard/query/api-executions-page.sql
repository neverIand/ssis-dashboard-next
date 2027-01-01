SET NOCOUNT ON;
DECLARE @from datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @to datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @folder nvarchar(128) = ?, @project nvarchar(128) = ?, @package nvarchar(260) = ?,
        @folder_pattern nvarchar(1024) = ?, @project_pattern nvarchar(1024) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?,
        @take int = ?, @upper bigint = ?, @last bigint = ?, @descending bit = ?;

-- Materialize at most 201 candidates before any recorded-count/logging lookup.
-- Catalog views retain the current connection identity's row visibility.
-- Fixed ID ranges retain a seekable order in cached plans.
CREATE TABLE #execution_page (
 execution_id bigint NOT NULL, folder_name nvarchar(128) COLLATE DATABASE_DEFAULT,
 project_name nvarchar(128) COLLATE DATABASE_DEFAULT, package_name nvarchar(260) COLLATE DATABASE_DEFAULT,
 project_lsn bigint NULL, environment_folder_name nvarchar(128) COLLATE DATABASE_DEFAULT NULL,
 environment_name nvarchar(128) COLLATE DATABASE_DEFAULT NULL, status int NULL,
 created_at datetimeoffset(7) NULL, started_at datetimeoffset(7) NULL, ended_at datetimeoffset(7) NULL);
-- For a reader who does not see all, the view tests the right to each execution, and the plans of the first two statements
-- tested the whole period before they chose the page: 10 to 29 s at 100,000. Joined as the view is written and by
-- loops, the executions are read along their IDs and the read ends with the page: 0.05 s. It is planned for 500 rows of all
-- executions, which suited catalogs from 3,000 to 100,000; without that, all operations could be read again for each
-- execution (2.8 s at 5,000). Who sees all keeps the plain text, which is faster below 4,000. Merge joins test the right to
-- every run between two that match (4.6 s for a rare package), and NO_PERFORMANCE_SPOOL took over 4 s at 1,000. Measured on
-- 1 January 2027 (docs/ACCEPTANCE.md, Overview for readers).
DECLARE @sees_all bit = CASE WHEN IS_SRVROLEMEMBER(N'sysadmin') = 1 OR IS_MEMBER(N'ssis_admin') = 1
                              OR IS_MEMBER(N'ssis_logreader') = 1 THEN 1 ELSE 0 END;
IF @sees_all = 1 AND @descending = 1
 INSERT INTO #execution_page
SELECT TOP (@take) e.execution_id, e.folder_name, e.project_name, e.package_name,
       e.project_lsn, e.environment_folder_name, e.environment_name, e.status,
       e.created_time AS created_at, e.start_time AS started_at, e.end_time AS ended_at
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
  AND e.execution_id <= CASE WHEN @last IS NULL OR @last > @upper THEN @upper ELSE @last - 1 END
ORDER BY e.execution_id DESC;
ELSE IF @sees_all = 1
 INSERT INTO #execution_page
SELECT TOP (@take) e.execution_id, e.folder_name, e.project_name, e.package_name,
       e.project_lsn, e.environment_folder_name, e.environment_name, e.status,
       e.created_time AS created_at, e.start_time AS started_at, e.end_time AS ended_at
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
  AND e.execution_id <= @upper
  AND e.execution_id > ISNULL(@last,CONVERT(bigint,0))
ORDER BY e.execution_id ASC;
ELSE IF @descending = 1
 INSERT INTO #execution_page
SELECT TOP (@take) e.execution_id, e.folder_name, e.project_name, e.package_name,
       e.project_lsn, e.environment_folder_name, e.environment_name, e.status,
       e.created_time AS created_at, e.start_time AS started_at, e.end_time AS ended_at
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
  AND e.execution_id <= CASE WHEN @last IS NULL OR @last > @upper THEN @upper ELSE @last - 1 END
ORDER BY e.execution_id DESC
OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@take = 500, @from = '0001-01-01', @to = '9999-12-31', @folder = NULL, @project = NULL, @package = NULL,
        @folder_pattern = NULL, @project_pattern = NULL, @s1 = NULL, @upper = 9223372036854775807, @last = NULL));
ELSE
 INSERT INTO #execution_page
SELECT TOP (@take) e.execution_id, e.folder_name, e.project_name, e.package_name,
       e.project_lsn, e.environment_folder_name, e.environment_name, e.status,
       e.created_time AS created_at, e.start_time AS started_at, e.end_time AS ended_at
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
  AND e.execution_id <= @upper
  AND e.execution_id > ISNULL(@last,CONVERT(bigint,0))
ORDER BY e.execution_id ASC
OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@take = 500, @from = '0001-01-01', @to = '9999-12-31', @folder = NULL, @project = NULL, @package = NULL,
        @folder_pattern = NULL, @project_pattern = NULL, @s1 = NULL, @upper = 9223372036854775807, @last = NULL));
-- Keep page selection ahead of the public view's permission expansion.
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

-- One value and a row count per execution, as in the calculated sorts, detail and History: a second system
-- LOGGING_LEVEL row must not repeat the execution or pick a level by row order.
SELECT p.*, loglevel.logging_level, loglevel.logging_rows, recorded.warning_count, recorded.error_count
FROM #execution_page AS p
INNER JOIN #page_counts AS recorded ON recorded.execution_id = p.execution_id
OUTER APPLY (
    SELECT COUNT_BIG(*) AS logging_rows,
           MAX(CONVERT(int, CASE WHEN v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL' THEN v.parameter_value END)) AS logging_level
    FROM catalog.execution_parameter_values AS v
    WHERE v.execution_id = p.execution_id AND v.object_type = 50 AND v.parameter_name = N'LOGGING_LEVEL'
) AS loglevel
ORDER BY CASE WHEN @descending = 1 THEN p.execution_id END DESC,
         CASE WHEN @descending = 0 THEN p.execution_id END ASC;
