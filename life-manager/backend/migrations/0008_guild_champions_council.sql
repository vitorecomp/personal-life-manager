-- =============================================================================
-- 0008_guild_champions_council.sql
-- The Guild, second phase: the shared MCP identity's policy, MCP attribution of approvals, champion
-- tokens, and the council. Owned by the intelligence service.
--
-- 1. guild_policy: per-domain READ | APPROVE | AUTO for MCP calls made with the shared identity
--    (PLM_MCP_TOKEN, the main Hermes profile: default knights and visitors). A domain without a row
--    is APPROVE (reads run, writes wait on the shrine).
-- 2. pending_mcp_approvals: who asked (`mcp_identity`: human | shared | champion) and, for a champion,
--    which knight (`agent_id`; a knight run's approvals are also linked through agent_run_id).
-- 3. agents.mcp_token_sha256: one champion per token.
-- 4. guild_councils / guild_council_turns: 2-4 knights deliberate on a topic in rounds (each turn a
--    gateway run of that knight, through the quest board), then the deliverables the operator
--    approves become quests and the minutes go to the vault (Reviews/Council/<date>-<slug>.md).
--
-- Grants (see 0005): svc_intelligence writes the new tables, every service role reads them. The new
-- tables have UUID / text keys, so there is no sequence to grant.
-- =============================================================================

-- 1. guild_policy -----------------------------------------------------------------
CREATE TABLE guild_policy (
    domain TEXT PRIMARY KEY CHECK (domain IN (
        'dashboards', 'todos', 'routines', 'goals', 'courses', 'finance', 'servers'
    )),
    mode TEXT NOT NULL CHECK (mode IN ('READ', 'APPROVE', 'AUTO')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. pending_mcp_approvals ----------------------------------------------------------
ALTER TABLE pending_mcp_approvals
    ADD COLUMN agent_id UUID NULL REFERENCES agents(id) ON DELETE SET NULL,
    ADD COLUMN mcp_identity TEXT NULL CHECK (mcp_identity IS NULL OR mcp_identity IN ('human', 'shared', 'champion'));

CREATE INDEX idx_pending_mcp_approvals_agent
    ON pending_mcp_approvals (agent_id) WHERE agent_id IS NOT NULL;

-- 3. agents ----------------------------------------------------------------------
CREATE UNIQUE INDEX idx_agents_mcp_token
    ON agents (mcp_token_sha256) WHERE mcp_token_sha256 IS NOT NULL;

-- 4. councils --------------------------------------------------------------------
CREATE TABLE guild_councils (
    id UUID PRIMARY KEY,
    topic TEXT NOT NULL CHECK (char_length(topic) BETWEEN 1 AND 4000),
    -- Participants in speaking order (2-4 knights).
    agent_ids UUID[] NOT NULL CHECK (cardinality(agent_ids) BETWEEN 2 AND 4),
    rounds_planned INTEGER NOT NULL DEFAULT 2 CHECK (rounds_planned BETWEEN 1 AND 6),
    rounds_done INTEGER NOT NULL DEFAULT 0 CHECK (rounds_done >= 0),
    -- deliberating: a round is running; open: waiting for the operator (another round, conclude);
    -- concluding: the deliverables are being drafted; concluded: deliverables ready for approval;
    -- approved: quests queued and minutes written.
    status TEXT NOT NULL DEFAULT 'deliberating' CHECK (status IN (
        'deliberating', 'open', 'concluding', 'concluded', 'approved'
    )),
    deliverables JSONB NULL,
    quest_ids UUID[] NOT NULL DEFAULT '{}',
    minutes_path TEXT NULL,
    last_error TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    concluded_at TIMESTAMPTZ NULL,
    approved_at TIMESTAMPTZ NULL
);

CREATE INDEX idx_guild_councils_recent ON guild_councils (created_at DESC);

CREATE TABLE guild_council_turns (
    id UUID PRIMARY KEY,
    council_id UUID NOT NULL REFERENCES guild_councils(id) ON DELETE CASCADE,
    round INTEGER NOT NULL CHECK (round >= 1),
    position INTEGER NOT NULL CHECK (position >= 0),
    agent_id UUID NULL REFERENCES agents(id) ON DELETE SET NULL,
    agent_slug TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    -- queued: not handed to the board yet or waiting there; running: its run is on the gateway;
    -- skipped: the knight could not take it (paused, deleted).
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
        'queued', 'running', 'completed', 'failed', 'skipped'
    )),
    quest_id UUID NULL REFERENCES agent_quests(id) ON DELETE SET NULL,
    run_id UUID NULL REFERENCES agent_runs(id) ON DELETE SET NULL,
    content TEXT NULL,
    error TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ NULL,
    UNIQUE (council_id, round, position)
);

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
        FOREACH tbl IN ARRAY ARRAY['guild_policy', 'guild_councils', 'guild_council_turns'] LOOP
            EXECUTE format('GRANT SELECT ON TABLE %I TO %I', tbl, role_name);
            IF svc = 'intelligence' THEN
                EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE %I TO %I', tbl, role_name);
            END IF;
        END LOOP;
    END LOOP;
END
$grants$;
