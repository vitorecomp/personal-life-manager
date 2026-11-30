-- =============================================================================
-- 0007_guild_core.sql
-- The Guild core: knights run asynchronously on the Hermes gateway (`POST /v1/runs` + a follower
-- reading `/v1/runs/{id}/events`), a real quest queue, and app-side metadata of gateway sessions.
-- Owned by the intelligence service.
--
-- 1. agents: how the guild draws a knight (gender, portrait / sprite assets), champion fields
--    (is_champion, briefing, mcp_token_sha256; provisioning comes later). `hermes_profile` now
--    means "the knight's own Hermes profile" (champions only): the old decorative labels are
--    cleared, as is the placeholder model the seeds put in model_config (a real gateway would
--    send it to the provider); a knight without a model uses the gateway's default.
-- 2. agent_runs: the gateway's run status set, gateway ids, the follower's resume point
--    (last_event_seq), the final answer, the open approval, a cost baseline. Rows of the old
--    synchronous runner are renamed (succeeded -> completed; awaiting_approval -> completed, the
--    turn had ended and its approval lives on in pending_mcp_approvals; a leftover running ->
--    interrupted).
-- 3. agent_quests: the quest board (manual, cron, event, webhook, council, recruit).
-- 4. session_meta: pinned / folder / archived / owner of gateway sessions (the gateway keeps the
--    transcripts; hermes_sessions_index stays as the legacy local archive).
--
-- Grants (see 0005): svc_intelligence writes the new tables, every service role reads them. Both
-- tables have non-serial keys, so there is no sequence to grant.
-- =============================================================================

-- 1. agents ---------------------------------------------------------------------
ALTER TABLE agents
    ADD COLUMN gender TEXT NOT NULL DEFAULT 'male' CHECK (gender IN ('male', 'female')),
    ADD COLUMN is_champion BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN briefing TEXT NULL,
    ADD COLUMN portrait_asset_id UUID NULL REFERENCES game_assets(id) ON DELETE SET NULL,
    ADD COLUMN sprite_asset_id UUID NULL REFERENCES game_assets(id) ON DELETE SET NULL,
    ADD COLUMN mcp_token_sha256 TEXT NULL;

UPDATE agents SET gender = 'female'
WHERE id IN ('01932a00-0000-7000-8000-000000000303', '01932a00-0000-7000-8000-000000000304');

UPDATE agents SET hermes_profile = NULL WHERE NOT is_champion;

UPDATE agents SET model_config = model_config - 'model'
WHERE model_config->>'model' IN ('hermes-3-llama-3.1-70b', 'nousresearch/hermes-3-llama-3.1-70b');

ALTER TABLE agents
    ALTER COLUMN model_config SET DEFAULT '{"thinking_effort":"medium","max_context_tokens":128000}'::jsonb;

-- 2. agent_runs -----------------------------------------------------------------
DO $drop_status_check$
DECLARE
    con TEXT;
BEGIN
    FOR con IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'agent_runs'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%status%'
    LOOP
        EXECUTE format('ALTER TABLE agent_runs DROP CONSTRAINT %I', con);
    END LOOP;
END
$drop_status_check$;

UPDATE agent_runs
SET status = CASE status
        WHEN 'succeeded' THEN 'completed'
        WHEN 'awaiting_approval' THEN 'completed'
        WHEN 'running' THEN 'interrupted'
        ELSE status
    END,
    finished_at = COALESCE(finished_at, NOW())
WHERE status IN ('succeeded', 'awaiting_approval', 'running');

ALTER TABLE agent_runs
    ADD CONSTRAINT agent_runs_status_check CHECK (status IN (
        'queued', 'running', 'waiting_for_approval', 'stopping',
        'completed', 'failed', 'cancelled', 'interrupted'
    )),
    ALTER COLUMN status SET DEFAULT 'queued',
    ADD COLUMN gateway_run_id TEXT NULL,
    ADD COLUMN gateway_session_id TEXT NULL,
    ADD COLUMN gateway_profile TEXT NULL,
    ADD COLUMN last_event_seq BIGINT NULL,
    ADD COLUMN output_text TEXT NULL,
    ADD COLUMN pending_approval JSONB NULL,
    ADD COLUMN cost_baseline_usd NUMERIC(12,6) NULL,
    ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX idx_agent_runs_gateway_run
    ON agent_runs (gateway_run_id) WHERE gateway_run_id IS NOT NULL;
CREATE INDEX idx_agent_runs_gateway_session
    ON agent_runs (gateway_session_id) WHERE gateway_session_id IS NOT NULL;
CREATE INDEX idx_agent_runs_active
    ON agent_runs (agent_id, started_at DESC)
    WHERE status IN ('queued', 'running', 'waiting_for_approval', 'stopping');

-- 3. agent_quests ---------------------------------------------------------------
CREATE TABLE agent_quests (
    id UUID PRIMARY KEY,
    agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
    input TEXT NOT NULL CHECK (char_length(input) BETWEEN 1 AND 32000),
    session_id TEXT NULL CHECK (session_id IS NULL OR char_length(session_id) BETWEEN 1 AND 256),
    position BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'dispatched', 'cancelled')),
    source TEXT NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'cron', 'event', 'webhook', 'council', 'recruit')),
    trigger_id UUID NULL REFERENCES agent_triggers(id) ON DELETE SET NULL,
    run_id UUID NULL REFERENCES agent_runs(id) ON DELETE SET NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NULL,
    -- A dispatcher holds a quest while it asks the gateway (see knights' quest dispatcher).
    claimed_until TIMESTAMPTZ NULL,
    last_error TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dispatched_at TIMESTAMPTZ NULL,
    CHECK ((status = 'dispatched') = (dispatched_at IS NOT NULL))
);

CREATE INDEX idx_agent_quests_board ON agent_quests (position, created_at) WHERE status = 'queued';
CREATE INDEX idx_agent_quests_agent ON agent_quests (agent_id, status);

ALTER TABLE agent_runs
    ADD COLUMN quest_id UUID NULL REFERENCES agent_quests(id) ON DELETE SET NULL;

-- 4. session_meta ---------------------------------------------------------------
CREATE TABLE session_meta (
    gateway_session_id TEXT PRIMARY KEY CHECK (char_length(gateway_session_id) BETWEEN 1 AND 256),
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    folder TEXT NULL CHECK (folder IS NULL OR char_length(folder) BETWEEN 1 AND 120),
    owner_agent_id UUID NULL REFERENCES agents(id) ON DELETE SET NULL,
    origin TEXT NOT NULL DEFAULT 'external' CHECK (origin IN (
        'hermes_view', 'frieren_popover', 'knight_run', 'guild', 'council', 'recruit', 'external'
    )),
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_session_meta_owner ON session_meta (owner_agent_id) WHERE owner_agent_id IS NOT NULL;

-- Grants --------------------------------------------------------------------------
DO $grants$
DECLARE
    svc TEXT;
    role_name TEXT;
    tbl TEXT;
BEGIN
    FOREACH svc IN ARRAY ARRAY['platform', 'sync', 'todos', 'routines', 'goals', 'courses',
                               'finance', 'dashboards', 'servers', 'intelligence'] LOOP
        role_name := 'svc_' || svc;
        -- 0005 skips the roles when the migrating user lacks CREATEROLE.
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            CONTINUE;
        END IF;
        FOREACH tbl IN ARRAY ARRAY['agent_quests', 'session_meta'] LOOP
            -- Normally already granted by 0005's default privileges; explicit in case another
            -- user runs this migration.
            EXECUTE format('GRANT SELECT ON TABLE %I TO %I', tbl, role_name);
            IF svc = 'intelligence' THEN
                EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE %I TO %I', tbl, role_name);
            END IF;
        END LOOP;
    END LOOP;
END
$grants$;
