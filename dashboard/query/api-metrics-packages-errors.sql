SET NOCOUNT ON;
DECLARE @targets xml = CONVERT(xml, ?);

-- The first error of each of a few failed executions.
CREATE TABLE #targets (execution_id bigint NOT NULL PRIMARY KEY);
INSERT #targets SELECT DISTINCT ids.i.value('.', 'bigint') FROM @targets.nodes('/t/i') AS ids(i);
CREATE TABLE #found (
 execution_id bigint NOT NULL PRIMARY KEY, event_id bigint NULL, message_time datetimeoffset(7),
 source_name nvarchar(4000) COLLATE DATABASE_DEFAULT, subcomponent_name nvarchar(4000) COLLATE DATABASE_DEFAULT,
 message nvarchar(1300) COLLATE DATABASE_DEFAULT, truncated bit);

-- No index holds the type of a message, so each log is read up to its first error, about 5 us for each message, or to its
-- end. Without the hint the search for one row walked the whole message table in the order of its IDs.
-- The type and the event name are those of the list of errors (api-events-page.sql).
INSERT #found
SELECT t.execution_id, x.event_id, x.message_time, x.source_name, x.subcomponent_name, x.message, x.truncated
FROM #targets AS t
OUTER APPLY (
    SELECT TOP (1) m.event_message_id AS event_id, m.message_time, m.message_source_name AS source_name, m.subcomponent_name,
           -- At most 1,300 UTF-16 units, without half a character at the cut. In a longer message the text of a query can
           -- stand before the error itself, so that one starts at the words of SSIS between the two.
           LEFT(b.text, CASE WHEN UNICODE(SUBSTRING(b.text, 1300, 1)) BETWEEN 55296 AND 56319 THEN 1299 ELSE 1300 END) AS message,
           CASE WHEN DATALENGTH(m.message) > 2600 THEN 1 ELSE 0 END AS truncated
    FROM catalog.event_messages AS m
    CROSS APPLY (SELECT CASE WHEN DATALENGTH(m.message) > 2600 THEN
        CHARINDEX(N'failed with the following error:', m.message COLLATE Latin1_General_100_BIN2) ELSE 0 END AS start) AS f
    CROSS APPLY (SELECT SUBSTRING(m.message COLLATE Latin1_General_100_BIN2, CASE WHEN f.start > 1 THEN f.start ELSE 1 END, 1301)
                 AS text) AS b
    WHERE m.operation_id = t.execution_id AND m.message_type = 120 AND m.event_name = N'OnError' AND m.event_message_id IS NOT NULL
    ORDER BY m.event_message_id
) AS x
OPTION (USE HINT ('DISABLE_OPTIMIZER_ROWGOAL'));

-- An execution that the public view does not return gets no row. Asked last, so that one deleted meanwhile does not pass
-- for one without an error.
SELECT f.execution_id, f.event_id, f.message_time, f.source_name, f.subcomponent_name, f.message, f.truncated
FROM #found AS f
CROSS APPLY (SELECT TOP (1) e.execution_id FROM catalog.executions AS e WHERE e.execution_id = f.execution_id) AS v
ORDER BY f.execution_id
OPTION (FORCE ORDER, LOOP JOIN);
