SET NOCOUNT ON;
DECLARE @execution_id bigint = ?, @take int = ?, @upper bigint = ?, @last bigint = ?, @show bit = ?,
        @by_path bit = ?, @descending bit = ?;

IF NOT EXISTS (SELECT 1 FROM catalog.executions WHERE execution_id = @execution_id)
BEGIN
    SELECT CONVERT(int, NULL) AS page_empty WHERE 1 = 0;
    RETURN;
END;

-- Only the bounded page is copied, in its order (position); values are converted for it alone. One fixed order
-- per statement keeps each cached plan to its own sort. A path order continues from the last row's ID: its path
-- is read here rather than carried in the cursor (paths reach 4,000 characters). Paths compare in the catalog's
-- collation, and the ID breaks ties, including paths equal under it.
DECLARE @value_page TABLE (position int IDENTITY(1, 1) NOT NULL, property_id bigint NOT NULL PRIMARY KEY);
DECLARE @last_path nvarchar(4000), @anchor_missing bit = 0;
IF @by_path = 0
BEGIN
    IF @descending = 0
        INSERT @value_page (property_id)
        SELECT TOP (@take) property_id FROM catalog.execution_property_override_values
        WHERE execution_id = @execution_id AND property_id <= @upper
          AND property_id > ISNULL(@last, CONVERT(bigint, 0))
        ORDER BY property_id ASC;
    ELSE
        INSERT @value_page (property_id)
        SELECT TOP (@take) property_id FROM catalog.execution_property_override_values
        WHERE execution_id = @execution_id AND property_id <= ISNULL(@last - 1, @upper)
        ORDER BY property_id DESC;
END
ELSE
BEGIN
    IF @last IS NOT NULL
    BEGIN
        SELECT @last_path = property_path FROM catalog.execution_property_override_values
        WHERE execution_id = @execution_id AND property_id = @last AND property_id <= @upper;
        -- The row the cursor continues from is gone: the caller restarts the order.
        IF @@ROWCOUNT = 0 SET @anchor_missing = 1;
    END;
    IF @anchor_missing = 0 AND @descending = 0
        INSERT @value_page (property_id)
        SELECT TOP (@take) property_id FROM catalog.execution_property_override_values
        WHERE execution_id = @execution_id AND property_id <= @upper
          AND (@last IS NULL OR property_path > @last_path OR (property_path = @last_path AND property_id > @last))
        ORDER BY property_path ASC, property_id ASC;
    ELSE IF @anchor_missing = 0
        INSERT @value_page (property_id)
        SELECT TOP (@take) property_id FROM catalog.execution_property_override_values
        WHERE execution_id = @execution_id AND property_id <= @upper
          AND (@last IS NULL OR property_path < @last_path OR (property_path = @last_path AND property_id < @last))
        ORDER BY property_path DESC, property_id DESC;
END;

DECLARE @value_rows TABLE (
    position int NOT NULL, property_id bigint NOT NULL PRIMARY KEY, property_path nvarchar(4000) NOT NULL,
    sensitive bit NOT NULL, value nvarchar(max) NULL
);
INSERT @value_rows
SELECT selected.position, p.property_id, p.property_path, p.sensitive,
       -- Bound UTF-16 explicitly; native SC LEFT can split a pair near 64 KiB.
       CASE WHEN DATALENGTH(v.permitted_value) > 65540
                  AND UNICODE(RIGHT(b.prefix, 1)) BETWEEN 55296 AND 56319
            THEN LEFT(b.prefix, 32769) ELSE b.prefix END
-- One seek per page row: a join to the catalog view checks permission for every override of the execution first.
FROM @value_page AS selected CROSS APPLY (
    SELECT TOP (1) o.property_id, o.property_path, o.sensitive, o.property_value
    FROM catalog.execution_property_override_values AS o
    WHERE o.execution_id = @execution_id AND o.property_id = selected.property_id) AS p
CROSS APPLY (SELECT CASE WHEN @show = 1 AND p.sensitive = 0 THEN p.property_value END AS permitted_value) AS v
CROSS APPLY (SELECT LEFT(v.permitted_value COLLATE Latin1_General_100_BIN2, 32770) AS prefix) AS b;

SELECT CASE WHEN r.property_id IS NULL THEN 1 ELSE 0 END AS page_empty, @anchor_missing AS anchor_missing,
       visible.execution_id, r.property_id, r.property_path, r.sensitive, r.value
FROM catalog.executions AS visible LEFT JOIN @value_rows AS r ON 1 = 1
WHERE visible.execution_id = @execution_id
ORDER BY r.position ASC;
