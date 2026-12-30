SET NOCOUNT ON;
DECLARE @execution_id bigint = ?, @take int = ?, @upper bigint = ?, @last bigint = ?,
        @last_time datetimeoffset(7) = CONVERT(datetimeoffset(7), ?), @last_number bigint = ?, @last_null bit = ?,
        @order tinyint = ?, @descending bit = ?, @result smallint = ?, @unrecorded bit = ?, @q nvarchar(2050) = ?;
-- @order: 0 statistics ID, 1 start, 2 end, 3 duration, 4 result, 5 executable name.
-- @result: one result code; @unrecorded: only rows without a result; @q: text in the name, the package or the path.

IF NOT EXISTS (SELECT 1 FROM catalog.executions WHERE execution_id = @execution_id)
BEGIN
    SELECT CONVERT(int, NULL) AS page_empty WHERE 1 = 0;
    RETURN;
END;

-- Copy only the bounded page, in its order (position); paths and executable metadata follow.
DECLARE @executable_page TABLE (
    position int IDENTITY(1, 1) NOT NULL, statistics_id bigint NOT NULL PRIMARY KEY, executable_id bigint NOT NULL,
    start_time datetimeoffset(7) NULL, end_time datetimeoffset(7) NULL, execution_result smallint NULL,
    -- A name page returns the names it was ordered by, even if the metadata changes before it is read again.
    name nvarchar(4000) NULL
);
DECLARE @last_rank int, @anchor_missing bit = 0;

-- Fixed orders keep ID range seeks usable in cached plans; every other order reads the execution's rows once and
-- keeps the page's rows in a top-N sort. Missing keys sort last in either direction; the ID breaks ties in the
-- order's direction.
IF @result IS NOT NULL OR @unrecorded = 1 OR @q IS NOT NULL
BEGIN
    -- A filter reads the execution's rows once in any order, so one statement for each direction serves them all, with
    -- the order's key as a time or a number. The names are ranked for the order by name alone, as below. Text compares as the
    -- search of the events does: literal, without regard to case.
    -- RECOMPILE costs about 0.1 s for each page and leaves only the order and the filters asked for in the plan: at
    -- 20,000 rows a text by ID took 3 s in place of 7.5 s for a reader with permission on single operations.
    DECLARE @needle nvarchar(2050) = LOWER(@q COLLATE Latin1_General_100_CI_AS_SC) COLLATE Latin1_General_100_BIN2;
    DECLARE @named TABLE (executable_id bigint NOT NULL PRIMARY KEY, name nvarchar(4000) NULL, name_rank int NULL, found bit NOT NULL);
    IF @q IS NOT NULL OR @order = 5
        INSERT @named (executable_id, name, found)
        SELECT e.executable_id, e.executable_name,
               CASE WHEN CHARINDEX(@needle, LOWER(e.executable_name COLLATE Latin1_General_100_CI_AS_SC) COLLATE Latin1_General_100_BIN2) > 0
                      OR CHARINDEX(@needle, LOWER(e.package_name COLLATE Latin1_General_100_CI_AS_SC) COLLATE Latin1_General_100_BIN2) > 0
                    THEN 1 ELSE 0 END
        FROM catalog.executables AS e
        WHERE e.execution_id = @execution_id;
    IF @order = 5
        UPDATE r SET name_rank = r.place
        FROM (SELECT name_rank, DENSE_RANK() OVER (ORDER BY name) AS place FROM @named WHERE name IS NOT NULL) AS r;
    IF @order = 0 SELECT @last_number = 0, @last_null = 0;
    ELSE IF @order = 5 AND @last IS NOT NULL
    BEGIN
        -- As below: the row that a name order continues from gives its rank, whether or not it still matches.
        SELECT @last_number = n.name_rank
        FROM catalog.executable_statistics AS s
        LEFT JOIN @named AS n ON n.executable_id = s.executable_id
        WHERE s.execution_id = @execution_id AND s.statistics_id = @last AND s.statistics_id <= @upper;
        IF @@ROWCOUNT = 0 SET @anchor_missing = 1;
        SET @last_null = CASE WHEN @last_number IS NULL THEN 1 ELSE 0 END;
    END;
    IF @anchor_missing = 0 AND @descending = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result, name)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result, n.name
        FROM catalog.executable_statistics AS s
        LEFT JOIN @named AS n ON n.executable_id = s.executable_id
        CROSS APPLY (SELECT CASE @order WHEN 1 THEN s.start_time WHEN 2 THEN s.end_time END AS time,
                            CASE @order WHEN 0 THEN 0 WHEN 4 THEN s.execution_result WHEN 5 THEN n.name_rank
                                WHEN 3 THEN CASE WHEN s.end_time >= s.start_time
                                    THEN DATEDIFF_BIG(second, s.start_time, s.end_time) * CONVERT(bigint, 10000000)
                                         + (DATEPART(nanosecond, s.end_time) - DATEPART(nanosecond, s.start_time)) / 100 END END AS number) AS k
        CROSS APPLY (SELECT CASE WHEN k.time IS NULL AND k.number IS NULL THEN 1 ELSE 0 END AS missing) AS m
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@result IS NULL OR s.execution_result = @result) AND (@unrecorded = 0 OR s.execution_result IS NULL)
          AND (@q IS NULL OR n.found = 1 OR CHARINDEX(@needle,
              LOWER(s.execution_path COLLATE Latin1_General_100_CI_AS_SC) COLLATE Latin1_General_100_BIN2) > 0)
          AND (@last IS NULL OR (@last_null = 0 AND (m.missing = 1 OR k.time > @last_time OR k.number > @last_number))
               OR (((@last_null = 1 AND m.missing = 1) OR k.time = @last_time OR k.number = @last_number) AND s.statistics_id > @last))
        ORDER BY m.missing ASC, k.time ASC, k.number ASC, s.statistics_id ASC
        OPTION (RECOMPILE);
    ELSE IF @anchor_missing = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result, name)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result, n.name
        FROM catalog.executable_statistics AS s
        LEFT JOIN @named AS n ON n.executable_id = s.executable_id
        CROSS APPLY (SELECT CASE @order WHEN 1 THEN s.start_time WHEN 2 THEN s.end_time END AS time,
                            CASE @order WHEN 0 THEN 0 WHEN 4 THEN s.execution_result WHEN 5 THEN n.name_rank
                                WHEN 3 THEN CASE WHEN s.end_time >= s.start_time
                                    THEN DATEDIFF_BIG(second, s.start_time, s.end_time) * CONVERT(bigint, 10000000)
                                         + (DATEPART(nanosecond, s.end_time) - DATEPART(nanosecond, s.start_time)) / 100 END END AS number) AS k
        CROSS APPLY (SELECT CASE WHEN k.time IS NULL AND k.number IS NULL THEN 1 ELSE 0 END AS missing) AS m
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@result IS NULL OR s.execution_result = @result) AND (@unrecorded = 0 OR s.execution_result IS NULL)
          AND (@q IS NULL OR n.found = 1 OR CHARINDEX(@needle,
              LOWER(s.execution_path COLLATE Latin1_General_100_CI_AS_SC) COLLATE Latin1_General_100_BIN2) > 0)
          AND (@last IS NULL OR (@last_null = 0 AND (m.missing = 1 OR k.time < @last_time OR k.number < @last_number))
               OR (((@last_null = 1 AND m.missing = 1) OR k.time = @last_time OR k.number = @last_number) AND s.statistics_id < @last))
        ORDER BY m.missing ASC, k.time DESC, k.number DESC, s.statistics_id DESC
        OPTION (RECOMPILE);
END
ELSE IF @order = 0
BEGIN
    IF @descending = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result
        FROM catalog.executable_statistics AS s
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper AND s.statistics_id > ISNULL(@last, CONVERT(bigint, 0))
        ORDER BY s.statistics_id ASC;
    ELSE
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result
        FROM catalog.executable_statistics AS s
        -- One clamped upper boundary keeps descending continuation a range seek.
        WHERE s.execution_id = @execution_id
          AND s.statistics_id <= CASE WHEN @last IS NULL OR @last > @upper THEN @upper ELSE @last - 1 END
        ORDER BY s.statistics_id DESC;
END
ELSE IF @order IN (1, 2)
BEGIN
    IF @descending = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result
        FROM catalog.executable_statistics AS s
        CROSS APPLY (SELECT CASE WHEN @order = 1 THEN s.start_time ELSE s.end_time END AS value) AS k
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value > @last_time))
               OR (((@last_null = 1 AND k.value IS NULL) OR k.value = @last_time) AND s.statistics_id > @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value ASC, s.statistics_id ASC;
    ELSE
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result
        FROM catalog.executable_statistics AS s
        CROSS APPLY (SELECT CASE WHEN @order = 1 THEN s.start_time ELSE s.end_time END AS value) AS k
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value < @last_time))
               OR (((@last_null = 1 AND k.value IS NULL) OR k.value = @last_time) AND s.statistics_id < @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value DESC, s.statistics_id DESC;
END
ELSE IF @order IN (3, 4)
BEGIN
    -- Duration in 100-ns ticks: whole seconds plus fractional ticks (no nanosecond BIGINT overflow), NULL without
    -- both times or for an end before its start, as the API reports it; the result is its code. DATEDIFF and the
    -- comparison use UTC and offsets are whole minutes, so no conversion is needed (measured cheaper than one).
    IF @descending = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result
        FROM catalog.executable_statistics AS s
        CROSS APPLY (SELECT s.start_time AS started, s.end_time AS ended) AS t
        CROSS APPLY (SELECT CASE WHEN @order = 4 THEN CONVERT(bigint, s.execution_result)
                                 WHEN t.ended >= t.started THEN DATEDIFF_BIG(second, t.started, t.ended) * CONVERT(bigint, 10000000)
                                      + (DATEPART(nanosecond, t.ended) - DATEPART(nanosecond, t.started)) / 100 END AS value) AS k
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value > @last_number))
               OR (((@last_null = 1 AND k.value IS NULL) OR k.value = @last_number) AND s.statistics_id > @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value ASC, s.statistics_id ASC;
    ELSE
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result
        FROM catalog.executable_statistics AS s
        CROSS APPLY (SELECT s.start_time AS started, s.end_time AS ended) AS t
        CROSS APPLY (SELECT CASE WHEN @order = 4 THEN CONVERT(bigint, s.execution_result)
                                 WHEN t.ended >= t.started THEN DATEDIFF_BIG(second, t.started, t.ended) * CONVERT(bigint, 10000000)
                                      + (DATEPART(nanosecond, t.ended) - DATEPART(nanosecond, t.started)) / 100 END AS value) AS k
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (k.value IS NULL OR k.value < @last_number))
               OR (((@last_null = 1 AND k.value IS NULL) OR k.value = @last_number) AND s.statistics_id < @last))
        ORDER BY CASE WHEN k.value IS NULL THEN 1 ELSE 0 END ASC, k.value DESC, s.statistics_id DESC;
END
ELSE
BEGIN
    -- Names compare in the catalog column's collation: rank the execution's names there once (names that compare
    -- equal share a rank) and page by rank. Joining the view for each statistics row would read the execution's
    -- statistics again per row. The page statements recompile: a plan cached for an execution with few names scans
    -- the whole table variable for every statistics row of a larger one (measured: 504,504 rows read for 2,000).
    DECLARE @names TABLE (executable_id bigint NOT NULL PRIMARY KEY, name nvarchar(4000) NULL, name_rank int NULL);
    INSERT @names (executable_id, name, name_rank)
    SELECT e.executable_id, e.executable_name,
           CASE WHEN e.executable_name IS NOT NULL THEN DENSE_RANK() OVER (ORDER BY e.executable_name) END
    FROM catalog.executables AS e
    WHERE e.execution_id = @execution_id;
    -- Executable names reach 4,000 characters, so a name order continues from the last row's ID: its rank is read
    -- here rather than a name carried in the cursor.
    IF @last IS NOT NULL
    BEGIN
        SELECT @last_rank = n.name_rank
        FROM catalog.executable_statistics AS s
        LEFT JOIN @names AS n ON n.executable_id = s.executable_id
        WHERE s.execution_id = @execution_id AND s.statistics_id = @last AND s.statistics_id <= @upper;
        -- The row the cursor continues from is gone: the caller restarts the order.
        IF @@ROWCOUNT = 0 SET @anchor_missing = 1;
        SET @last_null = CASE WHEN @last_rank IS NULL THEN 1 ELSE 0 END;
    END;
    IF @anchor_missing = 0 AND @descending = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result, name)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result, n.name
        FROM catalog.executable_statistics AS s
        LEFT JOIN @names AS n ON n.executable_id = s.executable_id
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (n.name_rank IS NULL OR n.name_rank > @last_rank))
               OR (((@last_null = 1 AND n.name_rank IS NULL) OR n.name_rank = @last_rank) AND s.statistics_id > @last))
        ORDER BY CASE WHEN n.name_rank IS NULL THEN 1 ELSE 0 END ASC, n.name_rank ASC, s.statistics_id ASC
        OPTION (RECOMPILE);
    ELSE IF @anchor_missing = 0
        INSERT @executable_page (statistics_id, executable_id, start_time, end_time, execution_result, name)
        SELECT TOP (@take) s.statistics_id, s.executable_id, s.start_time, s.end_time, s.execution_result, n.name
        FROM catalog.executable_statistics AS s
        LEFT JOIN @names AS n ON n.executable_id = s.executable_id
        WHERE s.execution_id = @execution_id AND s.statistics_id <= @upper
          AND (@last IS NULL OR (@last_null = 0 AND (n.name_rank IS NULL OR n.name_rank < @last_rank))
               OR (((@last_null = 1 AND n.name_rank IS NULL) OR n.name_rank = @last_rank) AND s.statistics_id < @last))
        ORDER BY CASE WHEN n.name_rank IS NULL THEN 1 ELSE 0 END ASC, n.name_rank DESC, s.statistics_id DESC
        OPTION (RECOMPILE);
END;

-- Fetch metadata once per selected executable. Inlining these public views can
-- repeat their underlying statistics scans for every observation in the page.
-- Twice the path character cap plus one preserves all valid supplementary
-- characters under both SC/non-SC collations, yet bounds oversized projections.
DECLARE @executable_metadata TABLE (
    executable_id bigint NOT NULL PRIMARY KEY, package_name nvarchar(260) NULL,
    package_path nvarchar(max) NULL, name nvarchar(4000) NULL
);
INSERT @executable_metadata
SELECT e.executable_id, e.package_name, LEFT(e.package_path, 32769), e.executable_name
FROM catalog.executables AS e
WHERE e.execution_id = @execution_id
  AND EXISTS (SELECT 1 FROM @executable_page AS p WHERE p.executable_id = e.executable_id);

-- A visible execution with an exhausted/empty page returns one internal marker;
-- no visible execution returns no rows, including revocation between queries.
SELECT CASE WHEN p.statistics_id IS NULL THEN 1 ELSE 0 END AS page_empty, @anchor_missing AS anchor_missing,
       p.statistics_id, visible.execution_id, p.executable_id,
       e.package_name, e.package_path,
       s.execution_path, CASE WHEN @order = 5 THEN p.name ELSE e.name END AS name,
       p.start_time AS started_at, p.end_time AS ended_at, p.execution_result
FROM catalog.executions AS visible
LEFT JOIN @executable_page AS p ON 1 = 1
-- One seek per page row: a join to the catalog view checks permission for every statistics row of the execution.
-- A row gone since the page was selected keeps a NULL path, as the join did.
OUTER APPLY (
    SELECT TOP (1) LEFT(o.execution_path, 32769) AS execution_path
    FROM catalog.executable_statistics AS o
    WHERE o.execution_id = @execution_id AND o.statistics_id = p.statistics_id) AS s
LEFT JOIN @executable_metadata AS e ON e.executable_id = p.executable_id
WHERE visible.execution_id = @execution_id
ORDER BY p.position ASC;
