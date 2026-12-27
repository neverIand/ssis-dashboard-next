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


-- Every order takes its page from the pairing of the whole execution: one read of its package-level start and post
-- events, each start paired with its exact identity's adjacent events (a start after a post or none, followed by a
-- post at or after it; no pairing for an identity with an unidentified start or post, a missing name or source, or a
-- path longer than the stored prefix). Both of two consecutive starts stay unpaired: which of them the next post ends
-- is not known. Posts above the start fence pair too. The view checks each message it returns for an account that is no
-- administrator, so a second read, or a search for the neighbours of each start on the page, costs more than this one.
CREATE TABLE #cohort (
    event_message_id bigint NOT NULL PRIMARY KEY, message_time datetimeoffset(7) NOT NULL, ended_at datetimeoffset(7) NULL,
    -- Names order in the catalog column's collation.
    package_name nvarchar(260) COLLATE DATABASE_DEFAULT NULL,
    -- Duration in 100-ns ticks, whole seconds plus fractional ticks (no nanosecond BIGINT overflow); an end is
    -- paired only at or after its start. DATEDIFF uses UTC and offsets are whole minutes.
    duration_ticks AS DATEDIFF_BIG(second, message_time, ended_at) * CONVERT(bigint, 10000000)
                      + (DATEPART(nanosecond, ended_at) - DATEPART(nanosecond, message_time)) / 100,
    unpaired AS CASE WHEN ended_at IS NULL THEN 1 ELSE 0 END);
INSERT #cohort (event_message_id, message_time, ended_at, package_name)
SELECT a.event_message_id, a.message_time,
       CASE WHEN a.tainted = 0 AND a.package_name IS NOT NULL AND a.source_id IS NOT NULL AND a.whole_path = 1
                 AND (a.previous_start IS NULL OR a.previous_start = 0) AND a.next_start = 0
                 AND a.next_time >= a.message_time THEN a.next_time END,
       a.package_name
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
        ) AS i
    ) AS e
) AS a
WHERE a.is_start = 1 AND a.child = 1 AND a.event_message_id IS NOT NULL AND a.event_message_id <= @upper;

-- Package names reach 260 characters, so a name order continues from the last row's ID: its name is read here
-- rather than carried in the cursor. A start gone since then restarts the order.
DECLARE @anchor_missing bit = 0, @last_name nvarchar(260);
IF @order = 2 AND @last IS NOT NULL
BEGIN
    SELECT @last_name = package_name FROM #cohort WHERE event_message_id = @last;
    IF @@ROWCOUNT = 0 SET @anchor_missing = 1;
    SET @last_null = CASE WHEN @last_name IS NULL THEN 1 ELSE 0 END;
END;

-- The page in its order (position). One fixed statement per order and direction; values remain typed sp_executesql
-- parameters, never SQL text. Missing keys come last in either direction; the ID breaks ties in the order's direction.
CREATE TABLE #child_page (position int IDENTITY(1, 1) NOT NULL, observation_id bigint NOT NULL PRIMARY KEY,
                          started_at datetimeoffset(7) NOT NULL, ended_at datetimeoffset(7) NULL);
DECLARE @candidate_sql nvarchar(max) = REPLACE(REPLACE(REPLACE(REPLACE(N'
INSERT #child_page (observation_id, started_at, ended_at)
SELECT TOP (@take) event_message_id, message_time, ended_at FROM #cohort
WHERE @last IS NULL OR ' + CASE @order
    WHEN 0 THEN N'event_message_id{after}@last ORDER BY event_message_id {direction};'
    WHEN 1 THEN N'message_time{after}@last_time OR (message_time=@last_time AND event_message_id{after}@last)
ORDER BY message_time {direction},event_message_id {direction};'
    ELSE N'(@last_null=0 AND ({k} IS NULL OR {k}{after}{bound}))
 OR (((@last_null=1 AND {k} IS NULL) OR {k}={bound}) AND event_message_id{after}@last)
ORDER BY CASE WHEN {k} IS NULL THEN 1 ELSE 0 END ASC,{k} {direction},event_message_id {direction};' END,
    N'{k}', CASE @order WHEN 2 THEN N'package_name' WHEN 3 THEN N'ended_at' WHEN 4 THEN N'duration_ticks' ELSE N'unpaired' END),
    N'{bound}', CASE @order WHEN 2 THEN N'@last_name' WHEN 3 THEN N'@last_time' ELSE N'@last_number' END),
    N'{after}', CASE WHEN @descending = 1 THEN N'<' ELSE N'>' END),
    N'{direction}', CASE WHEN @descending = 1 THEN N'DESC' ELSE N'ASC' END);
IF @anchor_missing = 0
    EXEC sys.sp_executesql @candidate_sql, N'@take int,@last bigint,@last_time datetimeoffset(7),@last_number bigint,
@last_null bit,@last_name nvarchar(260)', @take=@take, @last=@last, @last_time=@last_time, @last_number=@last_number,
     @last_null=@last_null, @last_name=@last_name;

DECLARE @child_starts TABLE (
    observation_id bigint NOT NULL PRIMARY KEY, package_name nvarchar(260) COLLATE Latin1_General_100_BIN2 NULL,
    execution_path nvarchar(max) COLLATE Latin1_General_100_BIN2 NULL, source_name nvarchar(4000) NULL, source_type smallint NULL
);
INSERT @child_starts
SELECT p.observation_id, e.package_name, LEFT(e.execution_path, 32769), e.message_source_name, e.message_source_type
FROM #child_page AS p JOIN catalog.event_messages AS e
  ON e.operation_id = @execution_id AND e.event_message_id = p.observation_id;

-- Retention between the narrow selection and metadata read exhausts the page
-- rather than fabricating a start with missing path/source metadata.
DELETE p FROM #child_page AS p
WHERE NOT EXISTS (SELECT 1 FROM @child_starts AS s WHERE s.observation_id = p.observation_id);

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
       s.execution_path, s.source_name, s.source_type, p.started_at, p.ended_at,
       @unidentified AS has_unidentified_starts
FROM catalog.executions AS visible
LEFT JOIN #child_page AS p ON 1 = 1
LEFT JOIN @child_starts AS s ON s.observation_id = p.observation_id
WHERE visible.execution_id = @execution_id
ORDER BY p.position ASC;
