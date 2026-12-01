# System Architecture (Personal Life Manager)

## 1. High-Level Topology

```mermaid
flowchart TD
    subgraph Clients["Client Surfaces (pnpm@10.34.7)"]
        Web["life-manager/apps/web\n(100% CSR Vite + React 19 SPA)"]
        Mobile["life-manager/apps/mobile\n(Capacitor Offline SQLite Companion)"]
    end

    Edge["hermes-edge (Caddy)\n0.0.0.0:8080, routes by path prefix\n(infra-deploy/Caddyfile, generated)"]

    subgraph Services["Per-domain services: one server binary, 127.0.0.1:8101-8110"]
        Platform["hermes-platform\n(auth, /api/events/stream, health,\nOpenAPI, static SPA, migrations)"]
        Sync["hermes-sync\n(/api/sync/*)"]
        Domains["hermes-todos, -routines, -goals,\n-courses, -finance, -dashboards, -servers\n(crates/life-ops)"]
        Intel["hermes-intelligence\n(crates/intelligence: Hermes chat, rmcp /mcp,\nthe Guild: quests, gateway runs, champions,\nVault watcher, Companion, game assets,\nAI monster generator + character gallery)"]
    end

    subgraph AILayer["External AI Runtime"]
        Gateway["Nous Research hermes gateway\n(http://127.0.0.1:8642/v1 + offline_mock fallback)"]
    end

    subgraph StorageLayer["Storage & Local Data (podman-compose.yml & data/)"]
        DB[("PostgreSQL 16 + pgvector\none database, role svc_name per service")]
        Redis[("Redis 7\ncache + event bus\nhermes:events / hermes:internal")]
        Vault[("data/ (gitignored)\nsecond-brain/ | knowledge-data/ | database/")]
    end

    subgraph Ingestion["Ingestion & Sync Scripts"]
        Crawlers["crawlers/\n(youtube-lists, youtube-ai, youtube-clean)"]
        Scripts["scripts/ & sub-systems/\n(download_brain.sh, sync_dropbox.sh)"]
    end

    Web <--> Edge
    Mobile <--> Edge
    Edge --> Platform
    Edge --> Sync
    Edge --> Domains
    Edge --> Intel
    Intel -- "/internal/mcp/tools, /internal/undo\n(service token)" --> Domains
    Domains -- "ports (HTTP)" --> Domains
    Intel <--> Gateway
    Gateway -. MCP Tools .-> Intel
    Platform <--> DB
    Sync <--> DB
    Domains <--> DB
    Intel <--> DB
    Sync -- "events" --> Redis
    Domains -- "events" --> Redis
    Intel -- "events" --> Redis
    Redis -- "SSE fan-in" --> Platform
    Redis -- "internal events" --> Domains
    Domains -- "routines: vault (rw)\ncourses: crawler data (ro)" --> Vault
    Intel -- "vault (rw)" --> Vault
    Crawlers --> Vault
    Scripts --> Vault
```

The shared code of every process lives in `crates/kit` (config, migrations, auth, request guard, event
bus, service list, table ownership, database roles, service token) and the types in `crates/domain`.
The same binary can also run every domain in one process (`server` without arguments): that
monolith is what dev mode (`./scripts/dev.sh`), the e2e suite and the rollback (`./scripts/dev.sh mono`)
run, with an in-process event bus and no database roles.

---

## 2. Component Interactions

1. **Single-Origin Web & API Delivery**:
   - In production (`podman-compose.yml`), `hermes-edge` (Caddy, pinned by digest) is the one port on the LAN (`:8080`). It sends each path prefix to the service that owns it: `/api/sync` to sync, `/api/projects`, `/api/tasks`, `/api/time`, `/api/timer`, `/api/time-sessions` to todos, `/api/routines`, `/api/checkins`, `/api/weekly-review`, ... to routines, `/api/goals`, `/api/yearly-cycles`, `/api/key-results` to goals, `/api/courses`, `/api/youtube`, ... to courses, `/api/finance` to finance, `/api/dashboards`, `/api/widgets`, `/api/life-score` to dashboards, `/api/servers` to servers, `/api/hermes`, `/api/mcp`, `/api/agents`, `/api/agent-runs`, `/api/guild`, `/api/quests`, `/api/vault`, `/api/companion`, `/api/game`, `/api/gallery` and `/mcp` to intelligence, and everything else (`/api/auth`, `/api/events/stream`, `/api/health`, `/api/openapi.json`, unknown `/api/*` as a JSON 404, the static `life-manager/apps/web/dist` bundle) to the platform. The prefixes are defined once in `life-manager/backend/crates/server/src/topology.rs`; `server caddy-routes` generates `life-manager/infra-deploy/Caddyfile` from them and a test keeps the committed file in sync. The edge streams SSE unbuffered (platform and intelligence) and answers `/internal/*` and `/healthz` with 404 itself.
   - The services listen on `127.0.0.1:8101`–`8110` (`HERMES_SERVICE_PORT`, shifted by `PORT_PREFIX`); each has `GET /healthz` for its container health check, and `GET /api/health/services` on the platform reports all ten. During active development, Vite HMR runs on `:5173` and proxies `/api` and `/mcp` to `:8080` (`HERMES_API_PROXY_TARGET`); `./scripts/dev.sh` runs both in containers, with the monolith rebuilt on every save.
   - Every route passes a request guard first, inside each service: a Host-header allowlist (DNS rebinding), a cross-site request check and a CORS allowlist limited to the mobile companion's origins. Authentication also runs in each service, before routing. No login is needed on the home LAN unless `REQUIRE_WEB_LOGIN=true`.

2. **Per-Domain Services, Table Ownership & Events**:
   - All services share one PostgreSQL database and read every table, but each table has one owner (`crates/kit/src/ownership.rs`). Migration `0005_service_roles.sql` creates a `NOLOGIN` role `svc_<name>` per service, with `SELECT` on everything and write rights only on the owned tables and their sequences; every service connects as `hermes` and runs `SET ROLE` (`DB_ROLE`). Exceptions: sync writes the 8 mobile-replicated tables in one transaction, every role may update the last-used columns of `api_tokens`/`web_sessions`, and the sync triggers are `SECURITY DEFINER`. Only the platform (or `server migrate`) applies migrations; the other services wait for the schema their build expects.
   - Work that touches another domain goes through its owner: `crates/life-ops/src/ports.rs` calls the owner's REST routes or `/internal/*` endpoints over HTTP (in-process in the monolith). `/internal/*` accepts only the service token (`plm_svc_...`, `HERMES_INTERNAL_TOKEN` or the value migration `0005` generated). Services find each other through `SVC_<SERVICE>_URL`, else the `UP_<SERVICE>` addresses `podman-compose.yml` sets.
   - Every service publishes its `SystemEvent`s on Redis (`hermes:events:<database>`). The platform subscribes and serves them as the single SSE stream (`/api/events/stream`) the web client keeps open; the client invalidates all its queries when the stream reconnects, because events published while it was down are lost (delivery over Redis is at-most-once). The Guild's quest dispatcher subscribes too, for event triggers.
   - Derived values are kept by workers that listen to `InternalEvent`s (`hermes:internal:<database>`) and recompute from the database, in batches of about 0.5 s and in full at startup: goal rollups in goals (`GoalInputsChanged`), course study time (the sum of ended time sessions) in courses (`StudyTimeChanged`), and the daily check-in / weekly review Markdown export in routines (`DailyCheckinChanged`). Readers such as the life score see goal progress and study time eventually (about half a second later); goal and course reads recompute on read.

3. **Life Operations & Offline-First Mobile Sync**:
   - `hermes-life-ops` (run by the domain services) persists canonical relational and vector state in **PostgreSQL 16 + `pgvector`** and caches transient state/quotes in **Redis 7**.
   - `apps/mobile` operates offline-first over local SQLite with `UUIDv7` primary keys and reconciles the 8 mobile tables (`projects`, `tasks`, `time_sessions`, `routines`, `routine_items`, `routine_logs`, `daily_checkins`, `companion_offline_phrases`) via `POST /api/sync/push` and `GET /api/sync/pull?since=last_seq` authenticated by `SHA-256`-hashed Personal Access Tokens (`plm_pat_...`). The sync service writes a push in one transaction. Writes to those tables are serialized (migration `0004_sync_log_commit_order.sql`), so `sync_change_log` sequence order equals commit order and a pull never skips a late commit. A push that touches their inputs also triggers the goal-rollup, study-time and check-in export workers, as the web routes do.

4. **AI Orchestration & 3-Tier `/mcp` Autonomy**:
   - `hermes-intelligence` bridges Hermes Chat (`04`), the Guild (`05`) and Frieren Companion (`06`; in the browser an animated mesh avatar that reacts to the chat stream, tasks, nudges and approvals) to Nous Research's `hermes gateway` (`HERMES_GATEWAY_URL`, forwarding `X-Hermes-Session-Key`). The browser never talks to the gateway (or to any AI provider): every call goes through the backend. Frieren and the legacy chat fall back to deterministic `offline_mock` responses when `:8642` is offline or a request outlasts `HERMES_GATEWAY_TIMEOUT_SECS` (default 300).
   - `/hermes` lists the gateway's sessions from every source (`/api/hermes/gateway/sessions*`; pins, folders and archiving are kept app-side in `session_meta`) and streams chats straight through; the older local session index stays as a read-only archive.
   - **The Guild**: a knight's work is an asynchronous gateway run (`POST /v1/runs`, `202`), queued on the quest board (`agent_quests`; manual, cron, event, webhook, council and recruit quests) and started when the gateway has capacity. A follower per active run reads `/v1/runs/{id}/events` with resume, re-attaches after a restart, records statuses, tool activity, approvals and clarifications (`knight_run_updated`, `knight_run_activity` on the event bus), and the operator steers, stops, approves or answers through the backend. Default knights share the main Hermes profile (per-run instructions, memory scope `X-Hermes-Session-Key: knight-<slug>`) and one MCP identity (`PLM_MCP_TOKEN`) governed by the guild policy (per domain `READ`, `APPROVE` or `AUTO`). Champions get their own Hermes profile, written atomically by the app into `hermes-mds/profiles/knight-<slug>/` and addressed as `/p/knight-<slug>/` (Hermes profile multiplexing), with their own MCP token and tool policy; demoting archives the profile. Councils run turns of 2–4 knights through the quest board and write their minutes into the vault.
   - **Character gallery**: knight and visitor looks (288×384 sheets of 48×48 frames, plus a 96×96 portrait) are `game_assets` rows of kind `knight`/`visitor` with a review status. A background worker in the intelligence service runs one generation job at a time (credits reserved at enqueue and refunded on failure; `NANOBANANA_DAILY_LIMIT` stays a hard cap), keeps the raw AI images (`game_asset_sources`) and pixelates them server-side with `node` running the same vendored codixel core as the browser wizard. Eighteen code-drawn placeholder looks are seeded as built-in entries.
   - All 7 Life Ops domains (`dashboards`, `todos`, `routines`, `goals`, `courses`, `finance`, `servers`) are exposed via `/mcp` under three safety tiers: `READ`, `IMMEDIATE_UNDO`, and `REQUIRE_APPROVAL`. A caller's `tools_policy` can only tighten a tier; finance writes and `command`/`sql` widgets always need approval. The intelligence service keeps the catalog, applies the gate, records approvals and undo snapshots, and runs each tool in the service that owns its domain (`POST /internal/mcp/tools`); undoing a change goes to that owner too (`POST /internal/undo`).
   - The finance service runs the market-data role: Yahoo Finance candles, dividends, splits and prices, Banco Central CDI/IPCA and Tesouro Transparente prices, stored in Postgres (`market_candles`, `market_events`, `benchmark_rates`, `tesouro_prices`) and refreshed in trading hours; a transactions ledger with B3 and template imports derives holdings and feeds the positions, portfolio history (value candles, TWR vs benchmarks) and allocation-drift endpoints. The browser only reads them through `/api/finance/*`.
   - The intelligence service also owns the web header's top-bar idle game data: the monster sprite sheets (`game_assets`, migration `0006_game_assets.sql`, `/api/game/assets`; four built-in placeholders seeded at startup) and the AI monster generator (`POST /api/game/generate`). The generator calls Google's Gemini image model with `NANOBANANA_API` (Gemini API first, Vertex AI express mode as the fallback, at most `NANOBANANA_DAILY_LIMIT` generations per process per day), so the key stays on the server; the browser pixelates the images to 32×32 frames (the vendored codixel core) and saves the sheet through `/api/game/assets`.

5. **Read-Only Crawler Ingestion & Vault Export**:
   - Python `crawlers/`, run by hand, populate `data/database/youtube-lists.sqlite` and `data/knowledge-data/youtube/`. Course Tracker (`10`, the courses service, which mounts them read-only) imports playlists strictly via `SQLITE_OPEN_READ_ONLY`, while Routine Check-ins & Weekly Reviews (`08`, the routines service) export atomic Markdown notes into `data/second-brain/{Daily,Reviews}/`. Only routines and intelligence mount the vault.

6. **Hermes Agent & Vault Editor Containers**:
   - The `hermes` service runs the official Hermes Agent image: it *is* the `hermes gateway` on `:8642` that `HERMES_GATEWAY_URL` points at. It reads and writes the vault (`data/second-brain/`, mounted at `/vault`), reads the crawler notes (`data/knowledge-data/`, read-only at `/knowledge`) and keeps its state (config, memory, sessions, skills) in `data/database/hermes-mds/`, which is backed up to Dropbox (except every `.env` in it, which holds champion keys). Its main profile reaches the app's `/mcp` through the edge with `PLM_MCP_TOKEN`; `hermes-intelligence` mounts `hermes-mds/profiles/` read-write to provision champions.
   - The `silverbullet` service is a web Markdown editor over the same vault on `127.0.0.1:3010`; the one-shot `silverbullet-libs` service installs its pinned libraries.
   - Hermes runs on the host network with a terminal, and the REST API needs no login on the LAN, so the `/mcp` approval tiers and the per-service database roles only bind an agent confined to MCP (see the security section of [AGENTS.md](../AGENTS.md)).
