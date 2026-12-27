SET NOCOUNT ON;
DECLARE @execution_id bigint = ?, @take int = ?, @upper bigint = ?, @last_data_type nvarchar(128) = ?, @last_id bigint = ?,
        @scopes tinyint = ?, @types int = ?, @descending bit = ?;

IF NOT EXISTS (SELECT 1 FROM catalog.executions WHERE execution_id = @execution_id)
BEGIN
    SELECT CONVERT(int, NULL) AS page_empty WHERE 1 = 0;
    RETURN;
END;

-- api-values-parameters-page.sql in the order of the data type, then the ID; the masks are those of that file and of
-- api-values-parameters-typed-page.sql (see there), here both optional. Types compare in the catalog's collation. The data
-- type is in no index, so every page reads the parameters of the execution; its own file keeps the other orders' seeks and
-- adds nothing to what they compile.
DECLARE @value_page TABLE (position int IDENTITY(1, 1) NOT NULL, execution_parameter_id bigint NOT NULL PRIMARY KEY);
IF @descending = 0
    INSERT @value_page (execution_parameter_id)
    SELECT TOP (@take) execution_parameter_id FROM catalog.execution_parameter_values
    WHERE execution_id = @execution_id AND execution_parameter_id <= @upper
      AND (@scopes IS NULL OR (CASE object_type WHEN 20 THEN 1 WHEN 30 THEN 2 WHEN 50 THEN 4 ELSE 0 END & @scopes) <> 0)
      AND (@types IS NULL OR (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
           WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
           WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
           WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
           WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0)
      AND (@last_id IS NULL OR parameter_data_type > @last_data_type
           OR (parameter_data_type = @last_data_type AND execution_parameter_id > @last_id))
    ORDER BY parameter_data_type ASC, execution_parameter_id ASC;
ELSE
    INSERT @value_page (execution_parameter_id)
    SELECT TOP (@take) execution_parameter_id FROM catalog.execution_parameter_values
    WHERE execution_id = @execution_id AND execution_parameter_id <= @upper
      AND (@scopes IS NULL OR (CASE object_type WHEN 20 THEN 1 WHEN 30 THEN 2 WHEN 50 THEN 4 ELSE 0 END & @scopes) <> 0)
      AND (@types IS NULL OR (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
           WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
           WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
           WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
           WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0)
      AND (@last_id IS NULL OR parameter_data_type < @last_data_type
           OR (parameter_data_type = @last_data_type AND execution_parameter_id < @last_id))
    ORDER BY parameter_data_type DESC, execution_parameter_id DESC;

DECLARE @value_rows TABLE (
    position int NOT NULL, execution_parameter_id bigint NOT NULL PRIMARY KEY, object_type smallint NOT NULL,
    name nvarchar(128) NOT NULL, sql_type nvarchar(128) NOT NULL,
    sensitive bit NOT NULL, [required] bit NOT NULL, value_set bit NOT NULL, runtime_override bit NOT NULL,
    value nvarchar(max) NULL
);
INSERT @value_rows
SELECT selected.position, p.execution_parameter_id, p.object_type, p.parameter_name, p.parameter_data_type,
       p.sensitive, p.[required], p.value_set, p.runtime_override,
       -- sql_variant is intrinsically bounded. Never fetch its raw value via ODBC.
       -- Preserve float precision and binary bytes; style 126 preserves date/time.
       CASE CONVERT(nvarchar(128), SQL_VARIANT_PROPERTY(v.permitted_value, 'BaseType'))
           WHEN N'float' THEN CONVERT(nvarchar(max), CONVERT(float, v.permitted_value), 3)
           WHEN N'real' THEN CONVERT(nvarchar(max), CONVERT(real, v.permitted_value), 3)
           WHEN N'binary' THEN CONVERT(nvarchar(max), CONVERT(varbinary(8000), v.permitted_value), 1)
           WHEN N'varbinary' THEN CONVERT(nvarchar(max), CONVERT(varbinary(8000), v.permitted_value), 1)
           ELSE CONVERT(nvarchar(max), v.permitted_value, 126)
       END
-- One seek per page row: a join to the catalog view checks permission for every parameter of the execution first.
FROM @value_page AS selected CROSS APPLY (
    SELECT TOP (1) o.execution_parameter_id, o.object_type, o.parameter_name, o.parameter_data_type, o.parameter_value,
           o.sensitive, o.[required], o.value_set, o.runtime_override
    FROM catalog.execution_parameter_values AS o
    WHERE o.execution_id = @execution_id AND o.execution_parameter_id = selected.execution_parameter_id) AS p
CROSS APPLY (SELECT CASE WHEN p.sensitive = 0 THEN p.parameter_value END AS permitted_value) AS v;

SELECT CASE WHEN r.execution_parameter_id IS NULL THEN 1 ELSE 0 END AS page_empty,
       visible.execution_id, r.execution_parameter_id, r.object_type, r.name, r.sql_type, r.sensitive, r.[required],
       r.value_set, r.runtime_override, r.value
FROM catalog.executions AS visible LEFT JOIN @value_rows AS r ON 1 = 1
WHERE visible.execution_id = @execution_id
ORDER BY r.position ASC;
