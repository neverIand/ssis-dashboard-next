SET NOCOUNT ON;
DECLARE @execution_id bigint = ?, @take int = ?, @upper bigint = ?, @last bigint = ?,
        @last_time datetimeoffset(7) = CONVERT(datetimeoffset(7), ?), @last_number bigint = ?, @last_null bit = ?,
        @order tinyint = ?, @descending bit = ?;
-- @order: 0 observation ID, 1 start, 2 package name, 3 end, 4 duration, 5 recording (a paired end or none).

IF NOT EXISTS (SELECT 1 FROM catalog.executions WHERE execution_id = @execution_id)
BEGIN
    SELECT CONVERT(int, NULL) AS page_empty WHERE 1 = 0;
    RETURN;
END;


-- Only IDs, times and the end (whole-execution orders) or name (name order) enter the bounded page, in its order
-- (position). The candidate is one fixed statement per order and direction; values remain typed sp_executesql
-- parameters, never SQL text.
CREATE TABLE #child_page (position int IDENTITY(1, 1) NOT NULL, observation_id bigint NOT NULL PRIMARY KEY,
                          started_at datetimeoffset(7) NOT NULL, ended_at datetimeoffset(7) NULL,
                          package_name nvarchar(260) COLLATE Latin1_General_100_BIN2 NULL);
DECLARE @paired_whole bit = 0;
-- A name page's distinct non-NULL names (NULL names never pair), keyed so the pairing read below can seek them.
DECLARE @page_names TABLE (package_name nvarchar(260) COLLATE Latin1_General_100_BIN2 NOT NULL PRIMARY KEY);
DECLARE @child_ends TABLE (observation_id bigint NOT NULL PRIMARY KEY, ended_at datetimeoffset(7) NULL);
DECLARE @anchor_missing bit = 0, @last_name nvarchar(260);
DECLARE @ceiling bigint = CASE WHEN @order = 0 AND @descending = 1 AND @last IS NOT NULL THEN @last - 1 ELSE @upper END;

-- Package names reach 260 characters, so a name order continues from the last row's ID: its name is read here
-- rather than carried in the cursor. A start gone since then restarts the order.
IF @order = 2 AND @last IS NOT NULL
BEGIN
    SELECT @last_name = package_name FROM catalog.event_messages
    WHERE operation_id = @execution_id AND event_message_id = @last AND event_message_id <= @upper
      AND event_name = N'OnPreExecute' AND package_path COLLATE Latin1_General_100_BIN2 = N'\Package'
      AND DATALENGTH(package_path) = 16 AND CHARINDEX(N'\' COLLATE Latin1_General_100_BIN2, execution_path, 2) > 0;
    IF @@ROWCOUNT = 0 SET @anchor_missing = 1;
    SET @last_null = CASE WHEN @last_name IS NULL THEN 1 ELSE 0 END;
END;

DECLARE @candidate_sql nvarchar(max) = CASE WHEN @order >= 3
    THEN N'
INSERT #child_page (observation_id, started_at, ended_at)
SELECT TOP (@take) event_message_id, message_time, ended_at FROM #cohort WHERE event_message_id <= @ceiling'
    ELSE N'
INSERT #child_page (observation_id, started_at, package_name)
SELECT TOP (@take) event_message_id, message_time, ' + CASE WHEN @order = 2 THEN N'package_name' ELSE N'NULL' END + N'
FROM catalog.event_messages
WHERE operation_id=@execution_id AND event_name=N''OnPreExecute''
 AND package_path COLLATE Latin1_General_100_BIN2=N''\Package'' AND DATALENGTH(package_path)=16
 AND CHARINDEX(N''\'' COLLATE Latin1_General_100_BIN2,execution_path,2)>0 AND event_message_id<=@ceiling' END
 + CASE WHEN @order = 0 THEN CASE WHEN @descending = 0 THEN N' AND event_message_id>ISNULL(@last,CONVERT(bigint,0)) ORDER BY event_message_id ASC;'
      ELSE N' ORDER BY event_message_id DESC;' END
   WHEN @order = 1 THEN CASE WHEN @descending = 0 THEN N' AND (@last IS NULL OR message_time>@last_time OR (message_time=@last_time AND event_message_id>@last)) ORDER BY message_time ASC,event_message_id ASC;'
      ELSE N' AND (@last IS NULL OR message_time<@last_time OR (message_time=@last_time AND event_message_id<@last)) ORDER BY message_time DESC,event_message_id DESC;' END
   -- Missing keys last in either direction; the ID breaks ties in the order's direction. Package names compare in
   -- the catalog column's collation.
   ELSE REPLACE(REPLACE(REPLACE(REPLACE(
        N' AND (@last IS NULL OR (@last_null=0 AND ({k} IS NULL OR {k}{after}{bound})) OR (((@last_null=1 AND {k} IS NULL) OR {k}={bound}) AND event_message_id{after}@last)) ORDER BY CASE WHEN {k} IS NULL THEN 1 ELSE 0 END ASC,{k} {direction},event_message_id {direction};',
        N'{k}', CASE @order WHEN 2 THEN N'package_name' WHEN 3 THEN N'ended_at' WHEN 4 THEN N'duration_ticks' ELSE N'unpaired' END),
        N'{bound}', CASE @order WHEN 2 THEN N'@last_name' WHEN 3 THEN N'@last_time' ELSE N'@last_number' END),
        N'{after}', CASE WHEN @descending = 1 THEN N'<' ELSE N'>' END),
        N'{direction}', CASE WHEN @descending = 1 THEN N'DESC' ELSE N'ASC' END) END;
DECLARE @candidate_parameters nvarchar(400) = N'@execution_id bigint,@take int,@ceiling bigint,@last bigint,
@last_time datetimeoffset(7),@last_number bigint,@last_null bit,@last_name nvarchar(260)';
-- Start, ID and name orders select their bounded page from the start events first.
IF @order <= 2 AND @anchor_missing = 0
    EXEC sys.sp_executesql @candidate_sql, @candidate_parameters, @execution_id=@execution_id, @take=@take,
     @ceiling=@ceiling, @last=@last, @last_time=@last_time, @last_number=@last_number, @last_null=@last_null,
     @last_name=@last_name;

-- End, duration and recording order every start of the execution by its pairing, so these orders pair the whole
-- execution before choosing the page: one read of its package-level start and post events, each start paired with
-- its exact identity's adjacent events (the rule the page pairing below applies to the page's starts: a start after
-- a post or none, followed by a post at or after it; no pairing for an identity with an unidentified start or post,
-- a missing name or source, or a path longer than the stored prefix). Posts above the start fence pair as on any
-- page. A name page, already selected, takes its ends from here too, pairing only the identities of its names: its
-- starts repeat few packages, whose gaps the page pairing searches one by one.
IF @order = 2
    -- Equality ignores trailing spaces, so names differing only by them share one key (and one filter value).
    INSERT @page_names SELECT DISTINCT package_name FROM #child_page WHERE package_name IS NOT NULL;
IF @order >= 3 OR @order = 2 AND EXISTS (SELECT 1 FROM @page_names)
BEGIN
    SET @paired_whole = 1;
    -- Duration in 100-ns ticks, whole seconds plus fractional ticks (no nanosecond BIGINT overflow); an end is
    -- paired only at or after its start. DATEDIFF uses UTC and offsets are whole minutes.
    CREATE TABLE #cohort (
        event_message_id bigint NOT NULL PRIMARY KEY, message_time datetimeoffset(7) NOT NULL, ended_at datetimeoffset(7) NULL,
        duration_ticks AS DATEDIFF_BIG(second, message_time, ended_at) * CONVERT(bigint, 10000000)
                          + (DATEPART(nanosecond, ended_at) - DATEPART(nanosecond, message_time)) / 100,
        unpaired AS CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END);
    INSERT #cohort (event_message_id, message_time, ended_at)
    SELECT a.event_message_id, a.message_time,
           CASE WHEN a.tainted = 0 AND a.package_name IS NOT NULL AND a.source_id IS NOT NULL AND a.whole_path = 1
                     AND (a.previous_start IS NULL OR a.previous_start = 0) AND a.next_start = 0
                     AND a.next_time >= a.message_time THEN a.next_time END
    FROM (
        SELECT e.event_message_id, e.message_time, e.is_start, e.child, e.package_name, e.source_id, e.whole_path,
               -- Unidentified events sort first, so an identity's first event says whether it has one. The windows
               -- run over the identity's rank, so their rows carry no path (wide rows spool through a worktable).
               CASE WHEN FIRST_VALUE(e.event_message_id) OVER (PARTITION BY e.key_rank ORDER BY e.event_message_id
                   ROWS UNBOUNDED PRECEDING) IS NULL THEN 1 ELSE 0 END AS tainted,
               LAG(e.is_start) OVER (PARTITION BY e.key_rank ORDER BY e.event_message_id) AS previous_start,
               LEAD(e.is_start) OVER (PARTITION BY e.key_rank ORDER BY e.event_message_id) AS next_start,
               LEAD(e.message_time) OVER (PARTITION BY e.key_rank ORDER BY e.event_message_id) AS next_time
        FROM (
            -- One rank per exact identity: binary comparison plus byte lengths, so trailing spaces differ.
            SELECT i.event_message_id, i.message_time, i.is_start, i.child, i.package_name, i.source_id, i.whole_path,
                   DENSE_RANK() OVER (ORDER BY i.package_name, i.package_bytes, i.execution_path, i.path_bytes,
                                               i.source_id, i.source_bytes, i.source_type) AS key_rank
            FROM (
                SELECT event_message_id, message_time, CASE WHEN event_name = N'OnPreExecute' THEN 1 ELSE 0 END AS is_start,
                       CASE WHEN CHARINDEX(N'\' COLLATE Latin1_General_100_BIN2, execution_path, 2) > 0 THEN 1 ELSE 0 END AS child,
                       CASE WHEN DATALENGTH(LEFT(execution_path, 32769)) = DATALENGTH(execution_path) THEN 1 ELSE 0 END
                           AS whole_path,
                       package_name COLLATE Latin1_General_100_BIN2 AS package_name,
                       execution_path COLLATE Latin1_General_100_BIN2 AS execution_path,
                       message_source_id COLLATE Latin1_General_100_BIN2 AS source_id, message_source_type AS source_type,
                       DATALENGTH(package_name) AS package_bytes, DATALENGTH(execution_path) AS path_bytes,
                       DATALENGTH(message_source_id) AS source_bytes
                FROM catalog.event_messages
                WHERE operation_id = @execution_id AND event_name IN (N'OnPreExecute', N'OnPostExecute')
                  AND package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(package_path) = 16
                  -- A whole identity or none: the name is part of it (equality here ignores trailing spaces, so
                  -- this may keep more identities, never fewer).
                  AND (@order >= 3 OR package_name COLLATE Latin1_General_100_BIN2 IN (SELECT n.package_name FROM @page_names AS n))
            ) AS i
        ) AS e
    ) AS a
    WHERE a.is_start = 1 AND a.child = 1 AND a.event_message_id IS NOT NULL AND a.event_message_id <= @upper;
END;

-- Whole-execution orders select their page from the pairing.
IF @order >= 3
    EXEC sys.sp_executesql @candidate_sql, @candidate_parameters, @execution_id=@execution_id, @take=@take,
     @ceiling=@ceiling, @last=@last, @last_time=@last_time, @last_number=@last_number, @last_null=@last_null,
     @last_name=@last_name;
DECLARE @child_starts TABLE (
    observation_id bigint NOT NULL PRIMARY KEY, started_at datetimeoffset(7) NOT NULL,
    package_name nvarchar(260) COLLATE Latin1_General_100_BIN2 NULL,
    execution_path nvarchar(max) COLLATE Latin1_General_100_BIN2 NULL,
    source_id nvarchar(38) COLLATE Latin1_General_100_BIN2 NULL,
    source_name nvarchar(4000) NULL, source_type smallint NULL, path_bytes bigint NULL
);
INSERT @child_starts
SELECT p.observation_id, p.started_at, e.package_name, LEFT(e.execution_path, 32769),
       e.message_source_id, e.message_source_name, e.message_source_type, DATALENGTH(e.execution_path)
FROM #child_page AS p JOIN catalog.event_messages AS e
  ON e.operation_id = @execution_id AND e.event_message_id = p.observation_id;

-- Retention between the narrow selection and metadata read exhausts the page
-- rather than fabricating a start with missing path/source metadata.
DELETE p FROM #child_page AS p
WHERE NOT EXISTS (SELECT 1 FROM @child_starts AS s WHERE s.observation_id = p.observation_id);

-- Orders by start or ID pair only the page's starts; the other orders paired the whole execution above.
IF @order >= 3
    INSERT @child_ends SELECT observation_id, ended_at FROM #child_page;
ELSE IF @order = 2
BEGIN
    -- A name page without pairable names (empty, expired or all NULL) has no ends.
    IF @paired_whole = 1
        INSERT @child_ends SELECT p.observation_id, c.ended_at FROM #child_page AS p
        LEFT JOIN #cohort AS c ON c.event_message_id = p.observation_id;
END
ELSE
BEGIN
    -- Share pairing work across repeated starts on one exact identity. DATALENGTH
    -- also distinguishes trailing spaces, which SQL equality alone would ignore.
    DECLARE @child_keys TABLE (
        key_id bigint NOT NULL PRIMARY KEY, package_name nvarchar(260) COLLATE Latin1_General_100_BIN2 NOT NULL,
        execution_path nvarchar(max) COLLATE Latin1_General_100_BIN2 NOT NULL,
        source_id nvarchar(38) COLLATE Latin1_General_100_BIN2 NOT NULL, source_type smallint NULL,
        first_id bigint NULL, last_id bigint NULL, before_id bigint NULL, after_id bigint NULL,
        open_before bit NOT NULL, open_after bit NOT NULL
    );
    -- A start longer than the stored path prefix never matches its own key, so it
    -- bounds nothing and stays unpaired.
    INSERT @child_keys (key_id, package_name, execution_path, source_id, source_type, first_id, last_id, open_before, open_after)
    SELECT MIN(observation_id), package_name, execution_path, source_id, source_type,
           MIN(CASE WHEN path_bytes = DATALENGTH(execution_path) THEN observation_id END),
           MAX(CASE WHEN path_bytes = DATALENGTH(execution_path) THEN observation_id END), 0, 0
    FROM @child_starts
    WHERE package_name IS NOT NULL AND source_id IS NOT NULL
    GROUP BY package_name, DATALENGTH(package_name), execution_path, DATALENGTH(execution_path),
             source_id, DATALENGTH(source_id), source_type;

    -- A key with an unidentified start/post anywhere in the execution cannot be
    -- ordered: none of its starts is paired, so it is never searched.
    UPDATE k SET open_before = 1, open_after = 1
    FROM @child_keys AS k
    WHERE k.first_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM catalog.event_messages AS e
        WHERE e.operation_id = @execution_id AND e.event_message_id IS NULL AND e.event_name IN (N'OnPreExecute', N'OnPostExecute')
          AND e.package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(e.package_path) = 16
          AND e.package_name COLLATE Latin1_General_100_BIN2 = k.package_name AND DATALENGTH(e.package_name) = DATALENGTH(k.package_name)
          AND e.execution_path COLLATE Latin1_General_100_BIN2 = k.execution_path AND DATALENGTH(e.execution_path) = DATALENGTH(k.execution_path)
          AND e.message_source_id COLLATE Latin1_General_100_BIN2 = k.source_id AND DATALENGTH(e.message_source_id) = DATALENGTH(k.source_id)
          AND (e.message_source_type = k.source_type OR (e.message_source_type IS NULL AND k.source_type IS NULL)));

    -- Pairing needs only each start's adjacent keyed start/post, never a key's
    -- other repetitions. @key_events holds the page starts and exactly those
    -- neighbors, so LAG/LEAD over it equal LAG/LEAD over the whole keyed history.
    DECLARE @key_events TABLE (
        key_id bigint NOT NULL, event_message_id bigint NOT NULL, is_start bit NOT NULL,
        message_time datetimeoffset(7) NULL, PRIMARY KEY (key_id, event_message_id)
    );
    DECLARE @key_starts TABLE (observation_id bigint NOT NULL PRIMARY KEY, key_id bigint NOT NULL,
                               previous_id bigint NULL, next_id bigint NULL);
    INSERT @key_starts
    SELECT s.observation_id, k.key_id,
           LAG(s.observation_id) OVER (PARTITION BY k.key_id ORDER BY s.observation_id),
           LEAD(s.observation_id) OVER (PARTITION BY k.key_id ORDER BY s.observation_id)
    FROM @child_starts AS s JOIN @child_keys AS k
      ON k.open_before = 1 AND s.path_bytes = DATALENGTH(s.execution_path)
     AND s.package_name = k.package_name AND DATALENGTH(s.package_name) = DATALENGTH(k.package_name)
     AND s.execution_path = k.execution_path AND DATALENGTH(s.execution_path) = DATALENGTH(k.execution_path)
     AND s.source_id = k.source_id AND DATALENGTH(s.source_id) = DATALENGTH(k.source_id)
     AND (s.source_type = k.source_type OR (s.source_type IS NULL AND k.source_type IS NULL));
    INSERT @key_events
    SELECT k.key_id, k.observation_id, 1, s.started_at
    FROM @key_starts AS k JOIN @child_starts AS s ON s.observation_id = k.observation_id;

    -- Between two page starts of one key lie the first start's next keyed event
    -- and the second start's previous one. Each gap is searched from both ends in
    -- doubling ID ranges, nearest first, and each end stops at its first keyed
    -- event, so a wide gap is read only from each end to its nearest keyed event:
    -- all of it only when its keyed events lie near one end, or it has none. A read
    -- returns start and post events at package level only; closed bounds on the ID
    -- let it seek the event table within the range, and a TOP bound on the range
    -- keeps it from becoming a join that scans every message. One end's find bounds
    -- the other end's search, which then stops there at the latest.
    DECLARE @gaps TABLE (
        gap_id bigint NOT NULL PRIMARY KEY, key_id bigint NOT NULL, low bigint NOT NULL, high bigint NOT NULL,
        low_found bigint NULL, high_found bigint NULL, low_open bit NOT NULL, high_open bit NOT NULL
    );
    INSERT @gaps
    SELECT observation_id, key_id, observation_id, next_id, NULL, NULL, 1, 1
    FROM @key_starts WHERE next_id IS NOT NULL;
    -- low and high bound the part of a gap not read yet. from_low 1 reads up from
    -- low, 0 down from high; a rest of at most two batches is read whole, from low.
    DECLARE @gap_ranges TABLE (pass int NOT NULL, gap_id bigint NOT NULL, from_low bit NOT NULL,
                               first_id bigint NOT NULL, last_id bigint NOT NULL, PRIMARY KEY (pass, gap_id, from_low));
    -- Gaps of different keys overlap, so each pass reads its ranges merged.
    DECLARE @read_ranges TABLE (pass int NOT NULL, first_id bigint NOT NULL, last_id bigint NOT NULL, PRIMARY KEY (pass, first_id));
    DECLARE @gap_events TABLE (
        event_message_id bigint NOT NULL PRIMARY KEY, is_start int NOT NULL, message_time datetimeoffset(7) NULL,
        package_name nvarchar(260) NULL, execution_path nvarchar(max) NULL, message_source_id nvarchar(38) NULL,
        message_source_type smallint NULL
    );
    DECLARE @gap_hits TABLE (pass int NOT NULL, gap_id bigint NOT NULL, from_low bit NOT NULL, event_message_id bigint NOT NULL,
                             PRIMARY KEY (pass, gap_id, from_low, event_message_id));
    DECLARE @gap_batch bigint = 64, @pass int = 0;
    WHILE EXISTS (SELECT 1 FROM @gaps WHERE low_open = 1 OR high_open = 1)
    BEGIN
        SET @pass += 1;
        -- Each open end first moves to the nearest message of this execution, by an
        -- ID-only seek on the operation index, so a stretch of other executions'
        -- messages is passed over unread and a gap with none of its own left closes.
        UPDATE g SET
            low = CASE WHEN g.low_open = 0 THEN g.low WHEN n.event_message_id IS NULL THEN g.high - 1 ELSE n.event_message_id - 1 END,
            high = CASE WHEN g.high_open = 0 THEN g.high WHEN p.event_message_id IS NOT NULL THEN p.event_message_id + 1
                        WHEN g.low_open = 1 THEN g.high ELSE g.low + 1 END
        FROM @gaps AS g
        OUTER APPLY (
            SELECT TOP (1) event_message_id FROM catalog.event_messages
            WHERE g.low_open = 1 AND operation_id = @execution_id AND event_message_id > g.low AND event_message_id < g.high
            ORDER BY event_message_id ASC
        ) AS n
        OUTER APPLY (
            SELECT TOP (1) event_message_id FROM catalog.event_messages
            WHERE g.high_open = 1 AND operation_id = @execution_id AND event_message_id > g.low AND event_message_id < g.high
            ORDER BY event_message_id DESC
        ) AS p
        WHERE g.low_open = 1 OR g.high_open = 1;
        INSERT @gap_ranges
        SELECT @pass, gap_id, 1, low + 1,
               CASE WHEN high_open = 1 AND high - low - 1 <= 2 * @gap_batch THEN high - 1
                    WHEN @gap_batch < high - 1 - low THEN low + @gap_batch ELSE high - 1 END
        FROM @gaps WHERE low_open = 1 AND low + 1 <= high - 1
        UNION ALL
        SELECT @pass, gap_id, 0, CASE WHEN @gap_batch < high - 1 - low THEN high - @gap_batch ELSE low + 1 END, high - 1
        FROM @gaps WHERE high_open = 1 AND low + 1 <= high - 1 AND NOT (low_open = 1 AND high - low - 1 <= 2 * @gap_batch);
        INSERT @read_ranges
        SELECT @pass, MIN(first_id), MAX(last_id)
        FROM (
            SELECT first_id, last_id, SUM(fresh) OVER (ORDER BY first_id, last_id ROWS UNBOUNDED PRECEDING) AS grp
            FROM (
                SELECT first_id, last_id,
                       CASE WHEN MAX(last_id) OVER (ORDER BY first_id, last_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
                                 >= first_id - 1 THEN 0 ELSE 1 END AS fresh
                FROM (SELECT DISTINCT first_id, last_id FROM @gap_ranges WHERE pass = @pass) AS d
            ) AS m
        ) AS n
        GROUP BY grp;
        INSERT @gap_events
        SELECT e.event_message_id, CASE WHEN e.event_name = N'OnPreExecute' THEN 1 ELSE 0 END, e.message_time,
               e.package_name, e.execution_path, e.message_source_id, e.message_source_type
        FROM @read_ranges AS r
        CROSS APPLY (
            SELECT TOP (r.last_id - r.first_id + 1) event_message_id, event_name, package_name, execution_path,
                   message_source_id, message_source_type, message_time
            FROM catalog.event_messages
            WHERE operation_id = @execution_id AND event_message_id >= r.first_id AND event_message_id <= r.last_id
              AND event_name IN (N'OnPreExecute', N'OnPostExecute')
              AND package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(package_path) = 16
            ORDER BY event_message_id ASC
        ) AS e
        WHERE r.pass = @pass AND NOT EXISTS (SELECT 1 FROM @gap_events AS x WHERE x.event_message_id = e.event_message_id);
        INSERT @gap_hits
        SELECT @pass, r.gap_id, r.from_low, e.event_message_id
        FROM @gap_ranges AS r
        JOIN @gaps AS g ON g.gap_id = r.gap_id
        JOIN @child_keys AS k ON k.key_id = g.key_id
        JOIN @gap_events AS e ON e.event_message_id >= r.first_id AND e.event_message_id <= r.last_id
        WHERE r.pass = @pass AND e.package_name COLLATE Latin1_General_100_BIN2 = k.package_name AND DATALENGTH(e.package_name) = DATALENGTH(k.package_name)
          AND e.execution_path COLLATE Latin1_General_100_BIN2 = k.execution_path AND DATALENGTH(e.execution_path) = DATALENGTH(k.execution_path)
          AND e.message_source_id COLLATE Latin1_General_100_BIN2 = k.source_id AND DATALENGTH(e.message_source_id) = DATALENGTH(k.source_id)
          AND (e.message_source_type = k.source_type OR (e.message_source_type IS NULL AND k.source_type IS NULL));
        -- A find moves the bound past itself so the other end can still reach it;
        -- a gap read whole settles both ends at once.
        UPDATE g SET
            low_found = ISNULL(a.low_first, g.low_found),
            high_found = CASE WHEN a.whole = 1 THEN a.low_last ELSE ISNULL(a.high_last, g.high_found) END,
            low = b.new_low, high = b.new_high,
            low_open = CASE WHEN g.low_open = 1 AND a.whole = 0 AND a.low_first IS NULL AND b.new_low + 1 <= b.new_high - 1 THEN 1 ELSE 0 END,
            high_open = CASE WHEN g.high_open = 1 AND a.whole = 0 AND a.high_last IS NULL AND b.new_low + 1 <= b.new_high - 1 THEN 1 ELSE 0 END
        FROM @gaps AS g
        CROSS APPLY (
            SELECT CASE WHEN g.low_open = 1 AND g.high_open = 1 AND g.high - g.low - 1 <= 2 * @gap_batch THEN 1 ELSE 0 END AS whole,
                   (SELECT MIN(event_message_id) FROM @gap_hits WHERE pass = @pass AND gap_id = g.gap_id AND from_low = 1) AS low_first,
                   (SELECT MAX(event_message_id) FROM @gap_hits WHERE pass = @pass AND gap_id = g.gap_id AND from_low = 1) AS low_last,
                   (SELECT MAX(event_message_id) FROM @gap_hits WHERE pass = @pass AND gap_id = g.gap_id AND from_low = 0) AS high_last,
                   (SELECT last_id FROM @gap_ranges WHERE pass = @pass AND gap_id = g.gap_id AND from_low = 1) AS low_end,
                   (SELECT first_id FROM @gap_ranges WHERE pass = @pass AND gap_id = g.gap_id AND from_low = 0) AS high_start
        ) AS a
        CROSS APPLY (
            SELECT CASE WHEN a.low_first IS NOT NULL THEN a.low_first - 1 ELSE ISNULL(a.low_end, g.low) END AS new_low,
                   CASE WHEN a.high_last IS NOT NULL THEN a.high_last + 1 ELSE ISNULL(a.high_start, g.high) END AS new_high
        ) AS b
        WHERE g.low_open = 1 OR g.high_open = 1;
        SET @gap_batch = CASE WHEN @gap_batch < 16777216 THEN @gap_batch * 2 ELSE @gap_batch END;
    END;
    INSERT @key_events
    SELECT g.key_id, e.event_message_id, MAX(e.is_start), MAX(e.message_time)
    FROM @gaps AS g JOIN @gap_events AS e ON e.event_message_id = g.low_found OR e.event_message_id = g.high_found
    GROUP BY g.key_id, e.event_message_id;

    -- Before each key's first and after its last page start the neighbor has no
    -- page bound. First look at the key's 64 nearest events of any kind, so each
    -- window reads at most 64 rows; a shorter window reached the execution's
    -- first/last event, so the key is settled. The windows select IDs alone, which
    -- the operation index orders, and only those IDs are then read for matching.
    DECLARE @windows TABLE (key_id bigint NOT NULL, before_key bit NOT NULL, event_message_id bigint NOT NULL,
                            PRIMARY KEY (key_id, before_key, event_message_id));
    INSERT @windows
    SELECT k.key_id, 1, w.event_message_id
    FROM @child_keys AS k
    CROSS APPLY (
        SELECT TOP (64) event_message_id FROM catalog.event_messages
        WHERE operation_id = @execution_id AND event_message_id < k.first_id
        ORDER BY event_message_id DESC
    ) AS w
    WHERE k.open_before = 1
    UNION ALL
    SELECT k.key_id, 0, w.event_message_id
    FROM @child_keys AS k
    CROSS APPLY (
        SELECT TOP (64) event_message_id FROM catalog.event_messages
        WHERE operation_id = @execution_id AND event_message_id > k.last_id
        ORDER BY event_message_id ASC
    ) AS w
    WHERE k.open_after = 1;
    UPDATE k SET before_id = w.found_id, open_before = CASE WHEN w.found_id IS NULL AND w.window_rows = 64 THEN 1 ELSE 0 END
    FROM @child_keys AS k
    CROSS APPLY (
        SELECT MAX(CASE WHEN m.matches = 1 THEN m.event_message_id END) AS found_id, COUNT(*) AS window_rows
        FROM @windows AS i
        OUTER APPLY (
            SELECT e.event_message_id, CASE WHEN e.event_name IN (N'OnPreExecute', N'OnPostExecute')
                         AND e.package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(e.package_path) = 16
                         AND e.package_name COLLATE Latin1_General_100_BIN2 = k.package_name AND DATALENGTH(e.package_name) = DATALENGTH(k.package_name)
                         AND e.execution_path COLLATE Latin1_General_100_BIN2 = k.execution_path AND DATALENGTH(e.execution_path) = DATALENGTH(k.execution_path)
                         AND e.message_source_id COLLATE Latin1_General_100_BIN2 = k.source_id AND DATALENGTH(e.message_source_id) = DATALENGTH(k.source_id)
                         AND (e.message_source_type = k.source_type OR (e.message_source_type IS NULL AND k.source_type IS NULL))
                        THEN 1 ELSE 0 END AS matches
            FROM catalog.event_messages AS e
            WHERE e.operation_id = @execution_id AND e.event_message_id = i.event_message_id
        ) AS m
        WHERE i.key_id = k.key_id AND i.before_key = 1
    ) AS w
    WHERE k.open_before = 1;
    UPDATE k SET after_id = w.found_id, open_after = CASE WHEN w.found_id IS NULL AND w.window_rows = 64 THEN 1 ELSE 0 END
    FROM @child_keys AS k
    CROSS APPLY (
        SELECT MIN(CASE WHEN m.matches = 1 THEN m.event_message_id END) AS found_id, COUNT(*) AS window_rows
        FROM @windows AS i
        OUTER APPLY (
            SELECT e.event_message_id, CASE WHEN e.event_name IN (N'OnPreExecute', N'OnPostExecute')
                         AND e.package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(e.package_path) = 16
                         AND e.package_name COLLATE Latin1_General_100_BIN2 = k.package_name AND DATALENGTH(e.package_name) = DATALENGTH(k.package_name)
                         AND e.execution_path COLLATE Latin1_General_100_BIN2 = k.execution_path AND DATALENGTH(e.execution_path) = DATALENGTH(k.execution_path)
                         AND e.message_source_id COLLATE Latin1_General_100_BIN2 = k.source_id AND DATALENGTH(e.message_source_id) = DATALENGTH(k.source_id)
                         AND (e.message_source_type = k.source_type OR (e.message_source_type IS NULL AND k.source_type IS NULL))
                        THEN 1 ELSE 0 END AS matches
            FROM catalog.event_messages AS e
            WHERE e.operation_id = @execution_id AND e.event_message_id = i.event_message_id
        ) AS m
        WHERE i.key_id = k.key_id AND i.before_key = 0
    ) AS w
    WHERE k.open_after = 1;

    -- Keys still open have no keyed event nearby. One shared walk per direction,
    -- in doubling batches nearest first, reads each event at most once and stops
    -- as soon as every open key is settled. Batch size bounds one statement, not
    -- how far a walk may go; a short batch means the execution's first/last
    -- event. End events can arrive above the start fence, so the forward walk is
    -- bounded only by the execution's last event.
    DECLARE @scan TABLE (event_message_id bigint NOT NULL PRIMARY KEY, key_id bigint NULL);
    DECLARE @cursor bigint = (SELECT MAX(first_id) FROM @child_keys WHERE open_before = 1), @batch int = 128, @read int;
    WHILE @cursor IS NOT NULL AND EXISTS (SELECT 1 FROM @child_keys WHERE open_before = 1)
    BEGIN
        INSERT @scan
        SELECT c.event_message_id, k.key_id
        FROM (
            SELECT TOP (@batch) event_message_id, package_name, execution_path, message_source_id, message_source_type
            FROM catalog.event_messages
            WHERE operation_id = @execution_id AND event_message_id < @cursor AND event_name IN (N'OnPreExecute', N'OnPostExecute')
              AND package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(package_path) = 16
            ORDER BY event_message_id DESC
        ) AS c
        LEFT JOIN @child_keys AS k
          ON k.open_before = 1 AND c.event_message_id < k.first_id
         AND c.package_name COLLATE Latin1_General_100_BIN2 = k.package_name AND DATALENGTH(c.package_name) = DATALENGTH(k.package_name)
         AND c.execution_path COLLATE Latin1_General_100_BIN2 = k.execution_path AND DATALENGTH(c.execution_path) = DATALENGTH(k.execution_path)
         AND c.message_source_id COLLATE Latin1_General_100_BIN2 = k.source_id AND DATALENGTH(c.message_source_id) = DATALENGTH(k.source_id)
         AND (c.message_source_type = k.source_type OR (c.message_source_type IS NULL AND k.source_type IS NULL));
        SET @read = @@ROWCOUNT;
        SET @cursor = CASE WHEN @read = @batch THEN (SELECT MIN(event_message_id) FROM @scan) END;
        UPDATE k SET before_id = f.found_id, open_before = 0
        FROM @child_keys AS k JOIN (SELECT key_id, MAX(event_message_id) AS found_id FROM @scan WHERE key_id IS NOT NULL GROUP BY key_id) AS f
          ON f.key_id = k.key_id;
        UPDATE @child_keys SET open_before = 0 WHERE open_before = 1 AND @cursor IS NULL;
        DELETE @scan;
        SET @batch = CASE WHEN @batch < 1048576 THEN @batch * 2 ELSE @batch END;
    END;

    SELECT @cursor = MIN(last_id), @batch = 128 FROM @child_keys WHERE open_after = 1;
    WHILE @cursor IS NOT NULL AND EXISTS (SELECT 1 FROM @child_keys WHERE open_after = 1)
    BEGIN
        INSERT @scan
        SELECT c.event_message_id, k.key_id
        FROM (
            SELECT TOP (@batch) event_message_id, package_name, execution_path, message_source_id, message_source_type
            FROM catalog.event_messages
            WHERE operation_id = @execution_id AND event_message_id > @cursor AND event_name IN (N'OnPreExecute', N'OnPostExecute')
              AND package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(package_path) = 16
            ORDER BY event_message_id ASC
        ) AS c
        LEFT JOIN @child_keys AS k
          ON k.open_after = 1 AND c.event_message_id > k.last_id
         AND c.package_name COLLATE Latin1_General_100_BIN2 = k.package_name AND DATALENGTH(c.package_name) = DATALENGTH(k.package_name)
         AND c.execution_path COLLATE Latin1_General_100_BIN2 = k.execution_path AND DATALENGTH(c.execution_path) = DATALENGTH(k.execution_path)
         AND c.message_source_id COLLATE Latin1_General_100_BIN2 = k.source_id AND DATALENGTH(c.message_source_id) = DATALENGTH(k.source_id)
         AND (c.message_source_type = k.source_type OR (c.message_source_type IS NULL AND k.source_type IS NULL));
        SET @read = @@ROWCOUNT;
        SET @cursor = CASE WHEN @read = @batch THEN (SELECT MAX(event_message_id) FROM @scan) END;
        UPDATE k SET after_id = f.found_id, open_after = 0
        FROM @child_keys AS k JOIN (SELECT key_id, MIN(event_message_id) AS found_id FROM @scan WHERE key_id IS NOT NULL GROUP BY key_id) AS f
          ON f.key_id = k.key_id;
        UPDATE @child_keys SET open_after = 0 WHERE open_after = 1 AND @cursor IS NULL;
        DELETE @scan;
        SET @batch = CASE WHEN @batch < 1048576 THEN @batch * 2 ELSE @batch END;
    END;

    -- Read only the settled boundary neighbors' name/time, by ID.
    INSERT @key_events
    SELECT n.key_id, e.event_message_id, MAX(CASE WHEN e.event_name = N'OnPreExecute' THEN 1 ELSE 0 END), MAX(e.message_time)
    FROM (SELECT key_id, before_id AS event_message_id FROM @child_keys WHERE before_id IS NOT NULL
          UNION SELECT key_id, after_id FROM @child_keys WHERE after_id IS NOT NULL) AS n
    JOIN catalog.event_messages AS e ON e.operation_id = @execution_id AND e.event_message_id = n.event_message_id
    WHERE NOT EXISTS (SELECT 1 FROM @key_events AS k WHERE k.key_id = n.key_id AND k.event_message_id = n.event_message_id)
    GROUP BY n.key_id, e.event_message_id;

    WITH adjacent_events AS (
        SELECT event_message_id, message_time,
               LAG(is_start) OVER (PARTITION BY key_id ORDER BY event_message_id) AS previous_start,
               LEAD(is_start) OVER (PARTITION BY key_id ORDER BY event_message_id) AS next_start,
               LEAD(message_time) OVER (PARTITION BY key_id ORDER BY event_message_id) AS next_time
        FROM @key_events
    )
    INSERT @child_ends
    SELECT e.event_message_id,
           -- Reject both starts in a consecutive-start ambiguity. Pairing starts
           -- and posts by independent row numbers would shift every later match
           -- after a missing end; choosing the next post could reuse another end.
           CASE WHEN (e.previous_start IS NULL OR e.previous_start = 0)
                      AND e.next_start = 0 AND e.next_time >= e.message_time THEN e.next_time END
    FROM adjacent_events AS e JOIN #child_page AS p ON p.observation_id = e.event_message_id;
END;

DECLARE @unidentified bit = CASE WHEN EXISTS (
    SELECT 1 FROM catalog.event_messages
    WHERE operation_id = @execution_id AND event_name = N'OnPreExecute' AND event_message_id IS NULL
      AND package_path COLLATE Latin1_General_100_BIN2 = N'\Package' AND DATALENGTH(package_path) = 16
      AND CHARINDEX(N'\' COLLATE Latin1_General_100_BIN2, execution_path, 2) > 0
) THEN 1 ELSE 0 END;

-- End events can arrive above the start ceiling. Observations stay live;
-- completion means an observed pair, never an inferred execution result.
SELECT CASE WHEN p.observation_id IS NULL THEN 1 ELSE 0 END AS page_empty, @anchor_missing AS anchor_missing,
       visible.execution_id, p.observation_id, s.package_name, N'\Package' AS package_path,
       s.execution_path, s.source_name, s.source_type, p.started_at, e.ended_at,
       @unidentified AS has_unidentified_starts
FROM catalog.executions AS visible
LEFT JOIN #child_page AS p ON 1 = 1
LEFT JOIN @child_starts AS s ON s.observation_id = p.observation_id
LEFT JOIN @child_ends AS e ON e.observation_id = p.observation_id
WHERE visible.execution_id = @execution_id
ORDER BY p.position ASC;
