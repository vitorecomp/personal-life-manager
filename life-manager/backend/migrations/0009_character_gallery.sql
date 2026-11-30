-- =============================================================================
-- 0009_character_gallery.sql
-- The character gallery: looks of guild knights and visitors (game_assets kinds `knight` and
-- `visitor`), the raw AI images behind them, gallery credits and the generation jobs. Owned by
-- the intelligence service.
--
-- 1. game_assets: kinds `knight` / `visitor` (288x384 sheets: 48x48 frames, 6 columns x 8 rows),
--    a 96x96 portrait, the review status (pending | approved | rejected | retired; monsters and
--    the seeded placeholders are approved), meta {archetype | look, gender, style_notes,
--    crest_color, pixelation, assign_to_agent_id}, free tags, and the pose generations a look
--    used / may use (1 credit = 16).
-- 2. game_asset_sources: the raw AI images of a look (reference, portrait, pose:<name>), so
--    re-pixelating costs nothing; one row per role (a regeneration replaces it).
-- 3. gallery_credits: the one balance row; gallery_credit_log: every change (+ added, - reserved
--    by a job or a pose extension, + refunds).
-- 4. gallery_jobs: one character each, processed one at a time by the intelligence service's
--    worker (resumes after a restart from the sources already stored).
--
-- Grants (see 0005): svc_intelligence writes the new tables, every service role reads them. The
-- new tables have UUID / constant keys, so there is no sequence to grant.
-- =============================================================================

-- 1. game_assets -------------------------------------------------------------------
DO $drop_kind_check$
DECLARE
    con TEXT;
BEGIN
    FOR con IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = 'game_assets'::regclass
          AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%kind%'
    LOOP
        EXECUTE format('ALTER TABLE game_assets DROP CONSTRAINT %I', con);
    END LOOP;
END
$drop_kind_check$;

ALTER TABLE game_assets
    ADD CONSTRAINT game_assets_kind_check CHECK (kind IN ('monster', 'knight', 'visitor')),
    ADD COLUMN portrait_png BYTEA NULL
        CHECK (portrait_png IS NULL OR octet_length(portrait_png) BETWEEN 1 AND 262144),
    ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved'
        CHECK (review_status IN ('pending', 'approved', 'rejected', 'retired')),
    ADD COLUMN meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN tags TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN pose_generations_used INTEGER NOT NULL DEFAULT 0 CHECK (pose_generations_used >= 0),
    ADD COLUMN pose_allowance INTEGER NOT NULL DEFAULT 16 CHECK (pose_allowance >= 0),
    ADD CONSTRAINT game_assets_character_sheet_check
        CHECK (kind = 'monster' OR (sheet_width = 288 AND sheet_height = 384
                                    AND frame_width = 48 AND frame_height = 48));

CREATE INDEX idx_game_assets_gallery ON game_assets (kind, review_status) WHERE kind <> 'monster';

-- 2. game_asset_sources --------------------------------------------------------------
CREATE TABLE game_asset_sources (
    asset_id UUID NOT NULL REFERENCES game_assets(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('reference', 'portrait') OR role ~ '^pose:[a-z_]{1,24}$'),
    png BYTEA NOT NULL CHECK (octet_length(png) BETWEEN 1 AND 16777216),
    mime TEXT NOT NULL DEFAULT 'image/png',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (asset_id, role)
);

-- 3. credits -----------------------------------------------------------------------
CREATE TABLE gallery_credits (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO gallery_credits (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

-- 4. jobs ------------------------------------------------------------------------
CREATE TABLE gallery_jobs (
    id UUID PRIMARY KEY,
    params JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    progress JSONB NOT NULL DEFAULT '{"step": "queued", "done": 0, "total": 0}'::jsonb,
    asset_id UUID NULL REFERENCES game_assets(id) ON DELETE SET NULL,
    error TEXT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    -- A queued job waits until then (the image model's daily limit resets at 00:00 UTC).
    next_attempt_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ NULL,
    finished_at TIMESTAMPTZ NULL
);

CREATE INDEX idx_gallery_jobs_open ON gallery_jobs (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX idx_gallery_jobs_asset ON gallery_jobs (asset_id) WHERE asset_id IS NOT NULL;

CREATE TABLE gallery_credit_log (
    id UUID PRIMARY KEY,
    delta INTEGER NOT NULL,
    balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
    reason TEXT NOT NULL CHECK (reason IN (
        'added', 'job_reserved', 'job_refund', 'pose_extension', 'pose_refund'
    )),
    asset_id UUID NULL REFERENCES game_assets(id) ON DELETE SET NULL,
    job_id UUID NULL REFERENCES gallery_jobs(id) ON DELETE SET NULL,
    note TEXT NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_gallery_credit_log_at ON gallery_credit_log (at DESC);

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
        FOREACH tbl IN ARRAY ARRAY['game_asset_sources', 'gallery_credits', 'gallery_jobs',
                                   'gallery_credit_log'] LOOP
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
