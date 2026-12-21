SET NOCOUNT ON;
DECLARE @execution_id bigint = ?, @take int = ?, @upper bigint = ?,
        @last_type smallint = ?, @last_name nvarchar(128) = ?, @last_id bigint = ?, @scopes tinyint = ?,
        @by_name bit = ?, @descending bit = ?, @types int = ?;

IF NOT EXISTS (SELECT 1 FROM catalog.executions WHERE execution_id = @execution_id)
BEGIN
    SELECT CONVERT(int, NULL) AS page_empty WHERE 1 = 0;
    RETURN;
END;

-- api-values-parameters-page.sql with a data type selection: the same seeks, orders and scope mask (see there),
-- plus @types, one bit per SSIS data type in the API's order: Boolean 1, Byte 2, DateTime 4, Decimal 8, Double 16,
-- Int16 32, Int32 64, Int64 128, SByte 256, Single 512, String 1024, UInt32 2048, UInt64 4096. A type matches only
-- its exact name: a binary collation, and an appended mark, since equality ignores trailing spaces. The data type is
-- in no index, so each seek checks it on the base row and may read every row of its range before the page fills.
-- This is its own file so that pages without a type selection keep their covered seeks (measured in PROGRESS).
DECLARE @value_page TABLE (position int IDENTITY(1, 1) NOT NULL, execution_parameter_id bigint NOT NULL PRIMARY KEY);
IF @by_name = 0
BEGIN
    -- Two ordered range seeks, each stopping at the page: the rest of the last row's scope (a continuation only),
    -- then the following codes, from the first to the last selected scope. Earlier pages and codes outside that range
    -- are not sought; a scope between two selected ones (package, for project and system) is in the range and the
    -- mask skips its rows, which the plan may still read.
    -- The API accepts a continuation only from a selected scope, so its own seek checks the type alone.
    DECLARE @low smallint = -32768, @high smallint = 32767, @after bit = 1;
    IF @last_id IS NOT NULL
    BEGIN
        IF @descending = 0
            IF @last_type = 32767 SET @after = 0 ELSE SET @low = @last_type + 1;
        ELSE
            IF @last_type = -32768 SET @after = 0 ELSE SET @high = @last_type - 1;
        IF @descending = 0
            INSERT @value_page (execution_parameter_id)
            SELECT TOP (@take) execution_parameter_id FROM catalog.execution_parameter_values
            WHERE execution_id = @execution_id AND object_type = @last_type
              AND execution_parameter_id > @last_id AND execution_parameter_id <= @upper
              AND (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
                   WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
                   WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
                   WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
                   WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0
            ORDER BY execution_parameter_id ASC;
        ELSE
            INSERT @value_page (execution_parameter_id)
            SELECT TOP (@take) execution_parameter_id FROM catalog.execution_parameter_values
            WHERE execution_id = @execution_id AND object_type = @last_type AND execution_parameter_id < @last_id
              AND execution_parameter_id <= @upper
              AND (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
                   WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
                   WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
                   WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
                   WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0
            ORDER BY execution_parameter_id DESC;
    END;
    -- The selected scopes narrow the following range to their first and last codes; the mask skips any between.
    IF @scopes IS NOT NULL
    BEGIN
        DECLARE @first smallint = CASE WHEN @scopes & 1 = 1 THEN 20 WHEN @scopes & 2 = 2 THEN 30 ELSE 50 END,
                @final smallint = CASE WHEN @scopes & 4 = 4 THEN 50 WHEN @scopes & 2 = 2 THEN 30 ELSE 20 END;
        IF @first > @low SET @low = @first;
        IF @final < @high SET @high = @final;
        IF @low > @high SET @after = 0;
    END;
    DECLARE @rest int = @take - (SELECT COUNT(*) FROM @value_page);
    IF @after = 1 AND @rest > 0
        IF @descending = 0
            INSERT @value_page (execution_parameter_id)
            SELECT TOP (@rest) execution_parameter_id FROM catalog.execution_parameter_values
            WHERE execution_id = @execution_id AND object_type BETWEEN @low AND @high AND execution_parameter_id <= @upper
              AND (@scopes IS NULL OR (CASE object_type WHEN 20 THEN 1 WHEN 30 THEN 2 WHEN 50 THEN 4 ELSE 0 END & @scopes) <> 0)
              AND (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
                   WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
                   WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
                   WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
                   WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0
            ORDER BY object_type ASC, execution_parameter_id ASC;
        ELSE
            INSERT @value_page (execution_parameter_id)
            SELECT TOP (@rest) execution_parameter_id FROM catalog.execution_parameter_values
            WHERE execution_id = @execution_id AND object_type BETWEEN @low AND @high AND execution_parameter_id <= @upper
              AND (@scopes IS NULL OR (CASE object_type WHEN 20 THEN 1 WHEN 30 THEN 2 WHEN 50 THEN 4 ELSE 0 END & @scopes) <> 0)
              AND (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
                   WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
                   WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
                   WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
                   WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0
            ORDER BY object_type DESC, execution_parameter_id DESC;
END
ELSE
BEGIN
    IF @descending = 0
        INSERT @value_page (execution_parameter_id)
        SELECT TOP (@take) execution_parameter_id FROM catalog.execution_parameter_values
        WHERE execution_id = @execution_id AND execution_parameter_id <= @upper
          AND (@scopes IS NULL OR (CASE object_type WHEN 20 THEN 1 WHEN 30 THEN 2 WHEN 50 THEN 4 ELSE 0 END & @scopes) <> 0)
          AND (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
               WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
               WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
               WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
               WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0
          AND (@last_id IS NULL OR parameter_name > @last_name
               OR (parameter_name = @last_name AND execution_parameter_id > @last_id))
        ORDER BY parameter_name ASC, execution_parameter_id ASC;
    ELSE
        INSERT @value_page (execution_parameter_id)
        SELECT TOP (@take) execution_parameter_id FROM catalog.execution_parameter_values
        WHERE execution_id = @execution_id AND execution_parameter_id <= @upper
          AND (@scopes IS NULL OR (CASE object_type WHEN 20 THEN 1 WHEN 30 THEN 2 WHEN 50 THEN 4 ELSE 0 END & @scopes) <> 0)
          AND (CASE (parameter_data_type + N'|') COLLATE Latin1_General_BIN2 WHEN N'Boolean|' THEN 1
               WHEN N'Byte|' THEN 2 WHEN N'DateTime|' THEN 4 WHEN N'Decimal|' THEN 8 WHEN N'Double|' THEN 16
               WHEN N'Int16|' THEN 32 WHEN N'Int32|' THEN 64 WHEN N'Int64|' THEN 128 WHEN N'SByte|' THEN 256
               WHEN N'Single|' THEN 512 WHEN N'String|' THEN 1024 WHEN N'UInt32|' THEN 2048
               WHEN N'UInt64|' THEN 4096 ELSE 0 END & @types) <> 0
          AND (@last_id IS NULL OR parameter_name < @last_name
               OR (parameter_name = @last_name AND execution_parameter_id < @last_id))
        ORDER BY parameter_name DESC, execution_parameter_id DESC;
END;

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
