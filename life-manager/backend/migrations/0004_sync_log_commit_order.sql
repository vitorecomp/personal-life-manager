-- =============================================================================
-- 0004_sync_log_commit_order.sql
-- Make sync_change_log.server_seq follow commit order.
--
-- Mobile pulls read `server_seq > since`. A BIGSERIAL hands out numbers when a row is inserted, not
-- when its transaction commits: a transaction that took seq 100 but committed after another that
-- took 101 would be skipped for good by a pull that ran in between (the client's cursor is already
-- at 101). Fix: every transaction that writes the log first takes one transaction-scoped advisory
-- lock and only then draws its sequence numbers. The lock is held until COMMIT/ROLLBACK, so
-- transactions append to the log one at a time and seq order equals commit order: once a reader
-- sees seq N, every seq below N is committed (or rolled back, and then never visible).
--
-- The lock key 8642080 is mirrored by `SYNC_LOG_LOCK_KEY` in crates/life-ops/src/sync.rs.
-- =============================================================================

-- Taken BEFORE a statement on a synced table touches any row, so a writer never holds row locks
-- while it waits for the log lock (that order would deadlock two writers of the same rows).
CREATE OR REPLACE FUNCTION fn_sync_change_log_lock()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(8642080);
    RETURN NULL;
END;
$$;

-- Draws server_seq under the lock (also covers direct inserts into the log, e.g. tombstones).
CREATE OR REPLACE FUNCTION fn_sync_change_log_assign_seq()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(8642080);
    NEW.server_seq := nextval(pg_get_serial_sequence('sync_change_log', 'server_seq')::regclass);
    RETURN NEW;
END;
$$;

-- The trigger assigns every seq; a column default would draw a second, wasted number per row.
-- The sequence stays owned by the column, so pg_get_serial_sequence/currval keep working.
ALTER TABLE sync_change_log ALTER COLUMN server_seq DROP DEFAULT;

CREATE TRIGGER trg_sync_change_log_assign_seq
    BEFORE INSERT ON sync_change_log
    FOR EACH ROW EXECUTE FUNCTION fn_sync_change_log_assign_seq();

CREATE TRIGGER trg_sync_lock_projects
    BEFORE INSERT OR UPDATE OR DELETE ON projects
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_tasks
    BEFORE INSERT OR UPDATE OR DELETE ON tasks
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_time_sessions
    BEFORE INSERT OR UPDATE OR DELETE ON time_sessions
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_routines
    BEFORE INSERT OR UPDATE OR DELETE ON routines
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_routine_items
    BEFORE INSERT OR UPDATE OR DELETE ON routine_items
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_routine_logs
    BEFORE INSERT OR UPDATE OR DELETE ON routine_logs
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_daily_checkins
    BEFORE INSERT OR UPDATE OR DELETE ON daily_checkins
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();

CREATE TRIGGER trg_sync_lock_companion_offline_phrases
    BEFORE INSERT OR UPDATE OR DELETE ON companion_offline_phrases
    FOR EACH STATEMENT EXECUTE FUNCTION fn_sync_change_log_lock();
