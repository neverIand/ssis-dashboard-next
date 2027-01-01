-- Capture a visible ID ceiling within the selected created-time cohort: the newest ID, found from the newest run downwards.
-- The hints are explained in api-executions-page.sql. With a literal TOP (1) the whole permission table was copied first.
-- Runs newer than the period are passed by one at a time, 0.6 s for all of 100,000; the newest period takes 3 ms.
DECLARE @from datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @to datetimeoffset(7) = CONVERT(datetimeoffset(7), ?),
        @folder nvarchar(128) = ?, @project nvarchar(128) = ?, @package nvarchar(260) = ?,
        @folder_pattern nvarchar(1024) = ?, @project_pattern nvarchar(1024) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?;
DECLARE @one bigint = 1;

SELECT MAX(n.execution_id) AS upper_id
FROM (
SELECT TOP (@one) e.execution_id
FROM catalog.executions AS e
WHERE e.created_time >= @from AND e.created_time < @to
  AND (@folder IS NULL OR e.folder_name = @folder)
  AND (@project IS NULL OR e.project_name = @project)
  AND (@package IS NULL OR e.package_name = @package)
  AND (@folder_pattern IS NULL OR e.folder_name LIKE @folder_pattern ESCAPE N'~')
  AND (@project_pattern IS NULL OR e.project_name LIKE @project_pattern ESCAPE N'~')
  AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
ORDER BY e.execution_id DESC
) AS n
OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@one = 500, @from = '0001-01-01', @to = '9999-12-31', @folder = NULL, @project = NULL, @package = NULL,
        @folder_pattern = NULL, @project_pattern = NULL, @s1 = NULL));
