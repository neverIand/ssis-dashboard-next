SET NOCOUNT ON;
DECLARE @after bigint = CONVERT(bigint, ?),
        @limit int = CONVERT(int, ?),
        @tracked xml = CONVERT(xml, ?);

-- No table variables: a poll runs every few seconds, mostly without a row, and SQL Server creates and
-- drops a table in tempdb for each one, which takes longer than all the reads.
--
-- The window is the next operation IDs above the high-water mark, at most @limit + 1. Executions are a
-- subset of operations, so a run of deployments or validations is read once and the mark moves past it.
-- Source 2: the window's operation IDs. Source 0: executions in that window. Both come from one read of
-- the window, so no execution is returned without its operation.
-- Source 3: operations in that window that create an execution (type 200) which is not there yet:
-- SSISDB commits the operation first and adds the execution in a later transaction. Whatever status
-- the operation has by then, so that it does not matter which of the two a plan reads first.
-- Source 1: tracked IDs at or below the mark: active executions and unresolved IDs, capped by the
-- caller, as XML in one bound parameter; NULL when there is none. text() reads a long list faster
-- than '.' does.
-- Each listed ID is one keyed lookup (TOP (1) per ID), so that work stays proportional to the lists, not
-- to the catalog. The window ends at @limit + 1 operations that the reader may see: operations above
-- the mark that it may not see are checked as well, at every poll, until one above them is visible.
SELECT v.source, v.execution_id, v.status, v.end_time
FROM (
    SELECT TOP (@limit + 1) o.operation_id, o.operation_type
    FROM catalog.operations AS o
    WHERE o.operation_id > @after
    ORDER BY o.operation_id
) AS w
OUTER APPLY (
    SELECT TOP (1) e.execution_id, e.status, e.end_time
    FROM catalog.executions AS e
    WHERE e.execution_id = w.operation_id
) AS x
CROSS APPLY (VALUES
    (CONVERT(tinyint, 2), w.operation_id, CONVERT(int, NULL), CONVERT(datetimeoffset(7), NULL)),
    (CONVERT(tinyint, 0), x.execution_id, x.status, x.end_time),
    (CONVERT(tinyint, 3), CASE WHEN x.execution_id IS NULL AND w.operation_type = 200 THEN w.operation_id END, NULL, NULL)
) AS v (source, execution_id, status, end_time)
WHERE v.execution_id IS NOT NULL
UNION ALL
SELECT CONVERT(tinyint, 1), x.execution_id, x.status, x.end_time
FROM (
    SELECT DISTINCT ids.i.value('(./text())[1]', 'bigint') AS execution_id
    FROM @tracked.nodes('/t/i') AS ids(i)
    WHERE @tracked IS NOT NULL
) AS t
CROSS APPLY (
    SELECT TOP (1) e.execution_id, e.status, e.end_time
    FROM catalog.executions AS e
    WHERE e.execution_id = t.execution_id
) AS x
WHERE t.execution_id <= @after;
