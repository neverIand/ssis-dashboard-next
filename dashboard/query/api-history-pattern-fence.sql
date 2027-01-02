-- The newest ID of the scope, found from the newest run downwards. The form is explained in api-history-page.sql; with a
-- literal TOP (1) a reader with rights on single executions would wait for a copy of the whole permission table.
SET NOCOUNT ON;
DECLARE @folder nvarchar(512) = ?, @project nvarchar(512) = ?, @package nvarchar(512) = ?,
        @s1 int = ?, @s2 int = ?, @s3 int = ?, @s4 int = ?, @s5 int = ?,
        @s6 int = ?, @s7 int = ?, @s8 int = ?, @s9 int = ?;
DECLARE @one bigint = 1;

SELECT MAX(n.execution_id) AS upper_id
FROM (
    SELECT TOP (@one) e.execution_id
    FROM catalog.executions AS e
    WHERE (@folder IS NULL OR e.folder_name LIKE @folder) AND (@project IS NULL OR e.project_name LIKE @project)
      AND (@package IS NULL OR e.package_name LIKE @package)
      AND (@s1 IS NULL OR e.status IN (@s1, @s2, @s3, @s4, @s5, @s6, @s7, @s8, @s9))
    ORDER BY e.execution_id DESC
) AS n
OPTION (FORCE ORDER, LOOP JOIN, OPTIMIZE FOR (@one = 500, @folder = NULL, @project = NULL, @package = NULL, @s1 = NULL));
