-- =============================================================================
-- 0006_game_assets.sql
-- Top-bar idle game assets (today: monsters), owned by the intelligence service.
--
-- A row holds one sprite sheet (PNG bytes, 32x32 frames in 3 rows: idle, hurt, death) and how to
-- animate it. Built-ins (`key` set, `built_in`) are inserted at startup by the intelligence
-- service (or the monolith) when their key is missing, never overwritten; they can be disabled or
-- get new art (`placeholder` then turns false) but not be deleted. User assets have no key.
-- The API validates the PNG (signature, IHDR, dimensions); the checks below are the backstop.
--
-- Grants (see 0005): svc_intelligence writes, every service role reads. The table has a UUID key,
-- so there is no serial sequence to grant.
-- =============================================================================

CREATE TABLE game_assets (
    id UUID PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('monster')),
    key TEXT NULL UNIQUE,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    built_in BOOLEAN NOT NULL DEFAULT FALSE,
    placeholder BOOLEAN NOT NULL DEFAULT FALSE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    energy TEXT NOT NULL CHECK (energy IN ('quick', 'shallow', 'deep', 'any')),
    tier TEXT NOT NULL CHECK (tier IN ('normal', 'elite', 'boss')),
    frame_width INTEGER NOT NULL DEFAULT 32,
    frame_height INTEGER NOT NULL DEFAULT 32,
    animations JSONB NOT NULL,
    sheet_png BYTEA NOT NULL CHECK (octet_length(sheet_png) BETWEEN 1 AND 262144),
    sheet_width INTEGER NOT NULL CHECK (sheet_width > 0),
    sheet_height INTEGER NOT NULL CHECK (sheet_height > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (built_in = (key IS NOT NULL))
);

DO $grants$
DECLARE
    svc TEXT;
    role_name TEXT;
BEGIN
    FOREACH svc IN ARRAY ARRAY['platform', 'sync', 'todos', 'routines', 'goals', 'courses',
                               'finance', 'dashboards', 'servers', 'intelligence'] LOOP
        role_name := 'svc_' || svc;
        -- 0005 skips the roles when the migrating user lacks CREATEROLE.
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            CONTINUE;
        END IF;
        -- Normally already granted by 0005's default privileges; explicit in case another user
        -- runs this migration.
        EXECUTE format('GRANT SELECT ON TABLE game_assets TO %I', role_name);
        IF svc = 'intelligence' THEN
            EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE game_assets TO %I', role_name);
        END IF;
    END LOOP;
END
$grants$;
