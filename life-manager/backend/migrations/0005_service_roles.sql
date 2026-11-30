-- =============================================================================
-- 0005_service_roles.sql
-- One shared database, ownership enforced per service.
--
-- 1. internal_service_secret: the service token (`plm_svc_...`) services authenticate to each
--    other with, generated once here unless HERMES_INTERNAL_TOKEN overrides it at runtime.
-- 2. The sync triggers become SECURITY DEFINER (pinned search_path), so a service writing a
--    replicated table appends to sync_change_log without rights on it.
-- 3. One NOLOGIN role per service, svc_<name>: SELECT on every table, INSERT/UPDATE/DELETE on the
--    tables it owns and their serial sequences (crates/kit/src/ownership.rs is the same map; a test
--    checks both agree).
--    Exceptions: svc_sync also writes the 8 tables the mobile app replicates; every role may update
--    the auth middleware's "last used" columns of api_tokens / web_sessions. The connecting user is
--    made a member of each role, so a service process connects as usual and runs `SET ROLE`.
--
-- Roles are cluster-wide: the role statements are idempotent and tolerate concurrent runs in other
-- databases of the same cluster (parallel test databases). A user without CREATEROLE gets a
-- WARNING and no roles; the split services then refuse to start unless DB_ROLE=none.
--
-- A later migration that adds a table must grant INSERT/UPDATE/DELETE on it to its owner
-- (SELECT for every role comes from the default privileges set below) and list it in ownership.rs.
-- =============================================================================

CREATE TABLE internal_service_secret (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    token TEXT NOT NULL CHECK (token LIKE 'plm_svc_%'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 64 hex characters from two random (v4) UUIDs: 244 random bits.
INSERT INTO internal_service_secret (id, token)
VALUES (
    1,
    'plm_svc_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
)
ON CONFLICT (id) DO NOTHING;

ALTER FUNCTION fn_record_mobile_sync_change() SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION fn_sync_change_log_assign_seq() SECURITY DEFINER SET search_path = public, pg_temp;

DO $roles$
DECLARE
    owned CONSTANT JSONB := '{
        "platform": ["users", "web_sessions", "api_tokens", "internal_service_secret"],
        "sync": ["sync_change_log",
                 "projects", "tasks", "time_sessions", "routines", "routine_items",
                 "routine_logs", "daily_checkins", "companion_offline_phrases"],
        "todos": ["projects", "tasks", "time_sessions"],
        "routines": ["routines", "routine_items", "routine_logs", "daily_checkins", "ideal_week_blocks"],
        "goals": ["yearly_cycles", "goals", "goal_key_results", "goal_checkins"],
        "courses": ["courses", "course_modules", "course_lessons"],
        "finance": ["portfolio_assets", "monthly_investment_plans", "retirement_config",
                    "portfolio_snapshots", "asset_quote_history", "fx_rates_cache"],
        "dashboards": ["dashboards", "dashboard_widgets"],
        "servers": ["server_nodes"],
        "intelligence": ["vault_embeddings", "agents", "agent_triggers", "hermes_sessions_index",
                         "agent_runs", "pending_mcp_approvals", "mcp_undo_actions",
                         "companion_offline_phrases"]
    }'::jsonb;
    svc TEXT;
    role_name TEXT;
    tbl TEXT;
    seq TEXT;
BEGIN
    FOR svc IN SELECT jsonb_object_keys(owned) LOOP
        role_name := 'svc_' || svc;

        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            BEGIN
                EXECUTE format('CREATE ROLE %I NOLOGIN', role_name);
            EXCEPTION
                WHEN duplicate_object OR unique_violation THEN
                    NULL; -- created concurrently by a migration in another database
                WHEN insufficient_privilege THEN
                    RAISE WARNING 'cannot create role % (needs CREATEROLE): per-service database roles are off', role_name;
                    RETURN;
            END;
        END IF;

        -- Lets the connecting user `SET ROLE` (superusers can anyway).
        BEGIN
            EXECUTE format('GRANT %I TO %I', role_name, current_user);
        EXCEPTION WHEN OTHERS THEN
            RAISE NOTICE 'membership of % in %: %', current_user, role_name, SQLERRM;
        END;

        EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', role_name);
        EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA public TO %I', role_name);
        -- Tables later migrations create (as this user) are readable by every service too.
        EXECUTE format(
            'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT ON TABLES TO %I',
            current_user, role_name
        );

        FOR tbl IN SELECT jsonb_array_elements_text(owned -> svc) LOOP
            EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE %I TO %I', tbl, role_name);
            -- Sequences of the table's serial columns (sync reads currval of server_seq).
            FOR seq IN
                SELECT s.oid::regclass::text
                FROM pg_class s
                JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass
                JOIN pg_class t ON t.oid = d.refobjid
                JOIN pg_namespace n ON n.oid = t.relnamespace
                WHERE s.relkind = 'S' AND d.deptype IN ('a', 'i')
                  AND n.nspname = 'public' AND t.relname = tbl
            LOOP
                EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO %I', seq, role_name);
            END LOOP;
        END LOOP;

        -- The auth middleware stamps when a credential was last used, in every service.
        EXECUTE format('GRANT UPDATE (last_used_at, updated_at) ON TABLE api_tokens TO %I', role_name);
        EXECUTE format('GRANT UPDATE (last_used_at) ON TABLE web_sessions TO %I', role_name);
    END LOOP;
END
$roles$;
