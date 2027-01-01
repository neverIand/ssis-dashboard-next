SET NOCOUNT ON;
-- Summary covers every status in the selected creation cohort, without event joins.
DECLARE @from datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @to datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @folder nvarchar(128) = ?, @project nvarchar(128) = ?, @package nvarchar(260) = ?,
        @folder_pattern nvarchar(1024) = ?, @project_pattern nvarchar(1024) = ?;

-- For a reader who does not see all, the view tests the right to each execution, and the statement below took over 30 s at 100,000
-- executions. Such a reader's cohort is read first, with the plan that api-metrics-packages.sql explains.
DECLARE @sees_all bit = CASE WHEN IS_SRVROLEMEMBER(N'sysadmin') = 1 OR IS_MEMBER(N'ssis_admin') = 1
                              OR IS_MEMBER(N'ssis_logreader') = 1 THEN 1 ELSE 0 END, @all bigint = 9223372036854775807;
-- One extra group lets the serializer reject overflow without returning partial totals.
IF @sees_all = 1
SELECT TOP (65537) e.status AS status_code, COUNT_BIG(*) AS execution_count
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
GROUP BY e.status
ORDER BY e.status;
ELSE
BEGIN
    CREATE TABLE #cohort (execution_id bigint NOT NULL PRIMARY KEY, status int NULL);
    INSERT #cohort
    SELECT TOP (@all) e.execution_id, e.status
    FROM catalog.executions AS e
    WHERE e.created_time >= @from AND e.created_time < @to
      AND (@folder IS NULL OR e.folder_name = @folder)
      AND (@project IS NULL OR e.project_name = @project)
      AND (@package IS NULL OR e.package_name = @package)
      AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
      AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
    OPTION (FORCE ORDER, LOOP JOIN, RECOMPILE, OPTIMIZE FOR (@all = 500));
    SELECT TOP (65537) c.status AS status_code, COUNT_BIG(*) AS execution_count
    FROM #cohort AS c GROUP BY c.status ORDER BY c.status;
END;
