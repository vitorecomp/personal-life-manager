# 🤖 AGENTS.md — Agent & Contributor Guide (Personal Life Manager)

Welcome to the **Personal Life Manager (Second Brain)** repository. This document establishes technical context, architectural standards, development workflows, and operational rules for AI agents and human contributors working within this codebase.

**Naming**: the system is *Personal Life Manager*. *Hermes* means the AI agent (Nous Research's Hermes Agent, its `hermes gateway`, the `/hermes` chat). Internal identifiers keep the `hermes` prefix of the former name `HERMES // OS` (`hermes-*` crates and containers, `@hermes/*` packages, `HERMES_*` settings, the `hermes-os` compose project); don't rename them, and never the compose project, whose volumes hold the database.

---

## 📌 1. Project Overview & Philosophy

**Personal Life Manager** is a daily-driver **Second Brain & Life Operations** system engineered to:
1. **Capture** external knowledge, playlists, notes, and quick-capture action items (`crawlers/`, Web `Cmd+K`, and Mobile Companion).
2. **Organize** structured life operations across todos, routines, OKR goals, courses, multi-market finance, and server infrastructure (`life-manager/backend/crates/life-ops`, `life-manager/apps/web`, `life-manager/apps/mobile`, `data/second-brain/`).
3. **Distill** intelligence through Nous Research's `hermes gateway` (`http://127.0.0.1:8642/v1`), semantic `pgvector` retrieval, YouTube AI note distillation (`crawlers/youtube-ai`), and the native Rust `/mcp` tool server (`life-manager/backend/crates/intelligence`).
4. **Express** actionable execution via the Multi-Dashboard Room Monitor (`/dashboard`, `/monitor`), Pomodoro/Stopwatch Focus Timer, `Q1–Q4` Yearly Blueprint, and Weekly Markdown Vault Reviews.

---

## 🏗️ 2. Repository Architecture & Layout

This repository is organized as a polyglot Rust + TypeScript + Python monorepo with strict module boundaries:

```text
personal-life-manager/
├── life-manager/                # Complete Life Manager app, code, tests, and v1.0 specs
│   ├── backend/                 # Multi-crate Rust 2024 Cargo workspace (domain, kit, life-ops, intelligence, server) + migrations/
│   ├── packages/                # @hermes/api-client (OpenAPI 3.1 SDK) & @hermes/ui (REF-02 Tactical FUI)
│   ├── apps/                    # @hermes/web (Vite + React 19 SPA) & @hermes/mobile (Capacitor SQLite companion)
│   ├── e2e/                     # Playwright E2E test suite & harness (its own pnpm workspace)
│   ├── systems-requirements/    # Authoritative v1.0 specifications (01-12) and visual reference atlas (REF-01..14)
│   ├── infra-deploy/            # Server images built by podman (Dockerfile release, Dockerfile.dev), the generated edge Caddyfile, initdb/01-pgvector.sql
│   ├── mise.toml                # Toolchain manager config (Rust stable, Node 24, pnpm 10.34.7)
│   ├── package.json             # pnpm@10.34.7 workspace manifest (the pnpm workspace root)
│   └── pnpm-workspace.yaml      # Workspace globs (apps/*, packages/*)
├── crawlers/                    # Python data collectors (youtube-lists, youtube-ai, youtube-clean), run by hand
├── scripts/                     # download_brain.sh, sync_dropbox.sh, dev.sh, silverbullet-libs.sh, git-hooks/
├── sub-systems/                 # Standalone bots and calculation tools (auto-players, satisfatory-plan)
├── documentation/               # High-level architecture and CODE methodology guides
├── data/                        # [GITIGNORED — ZERO TRACKED FILES] Local private data
│   ├── second-brain/            # Obsidian vault (its own git repository), mounted by hermes, silverbullet, hermes-routines & hermes-intelligence
│   ├── knowledge-data/          # Crawler output (Markdown notes), backed up to Dropbox only
│   └── database/                # Crawler SQLite files, hermes-mds/ (Hermes Agent state)
├── podman-compose.yml           # The stack: postgres, redis, 10 hermes-<service> containers, hermes-edge, hermes, silverbullet(-libs); hermes-server (monolith, profile mono)
├── podman-compose.mono.yml      # Rollback overlay: the release image as the monolith (hermes-server), split services parked
└── podman-compose.dev.yml       # Dev-mode overlay: the monolith under watchexec + Vite dev server (web), split services parked
```

### Module Responsibilities & Tech Stacks

| Module | Primary Language / Stack | Role & Purpose | Key Entrypoints / Specs |
| :--- | :--- | :--- | :--- |
| **`life-manager/backend/`** | Rust (`2024` edition, `rust-version = "1.89"`; images build with `rust:1.95`), Axum, Tokio, SQLx, `rmcp`, `utoipa` | REST + SSE API, `/mcp` Streamable HTTP server (7 Life Ops domains), `hermes gateway` bridge, and static SPA server. One `server` binary runs either every domain in one process (the monolith) or one per-domain service (`server serve <service>`) behind the Caddy edge. | `life-manager/backend/Cargo.toml`, `crates/server/src/main.rs`, `crates/server/src/topology.rs`, `crates/kit/src/service.rs` |
| **`life-manager/packages/ui`** | TypeScript `~5.8.3`, React 19, Tailwind CSS v4 | Shared `REF-02` `0px` rectilinear Tactical FUI tokens, HUD loaders (`REF-08`–`12`), charts (`REF-06`–`07`), and pixelated `PNG + JSON` sprite renderers (`REF-13`, `REF-14`). | `packages/ui/src/index.ts`, `packages/ui/src/styles.css` |
| **`life-manager/packages/api-client`** | TypeScript `~5.8.3`, `@hey-api/openapi-ts`, TanStack Query v5 | Shared OpenAPI 3.1 client SDK and query helpers consumed by both `apps/web` and `apps/mobile`, generated from `packages/api-client/openapi.json` (`codegen` script). | `packages/api-client/src/index.ts` |
| **`life-manager/apps/web`** | Vite 7, React 19, TanStack Query v5, Zustand | 100% client-rendered Web SPA covering Room Monitor (`03`), Hermes (`04`), the Guild (`05`, formerly Knights), Frieren (`06`), Todos (`07`), Routines (`08`), Goals (`09`), Courses (`10`), Finance (`11`) and Config (`12`), plus the top-bar idle game in the header. Routing is a hand-written pathname switch (`src/app/router.tsx`): `/dashboard[/<slug>]`, `/monitor`, `/hermes`, `/agents` (alias `/knights`), `/todos`, `/routines`, `/goals`, `/courses`, `/finance`, `/finance/retirement`, `/finance/stock-cycle`, `/config`. Code is split into `src/app/`, `src/shared/` and one `src/features/<domain>/` folder per page (see §5.2). | `apps/web/src/main.tsx`, `apps/web/src/app/router.tsx`, `apps/web/vite.config.ts` |
| **`life-manager/apps/mobile`** | Capacitor 8, Vite 7, React 19, `@capacitor-community/sqlite`, `sql.js` | Offline-first companion app strictly scoped to `ROUTINES`, `TODOS`, `COMPANION`, and `UPLINK_CONFIG` with `UUIDv7` delta sync (`/api/sync/*`). | `apps/mobile/capacitor.config.ts`, `apps/mobile/src/App.tsx` |
| **`crawlers/`** | Python 3 | YouTube playlist/transcript collectors (`youtube-lists`, `youtube-ai`, `youtube-clean`) and a template for future content crawlers. | `crawlers/README.md`, `crawlers/template_crawler.py` |
| **`life-manager/infra-deploy/`** | Podman (OCI images), Caddy | Multi-stage release `Dockerfile` (web build, Rust build, Debian runtime; one image for every server container), dev `Dockerfile.dev` (Rust + watchexec), the edge `Caddyfile` (generated by `server caddy-routes`, kept in sync by a test), and `initdb/01-pgvector.sql`. The services are defined in the root compose files. | `life-manager/infra-deploy/Dockerfile`, `life-manager/infra-deploy/Caddyfile`, `podman-compose.yml`, `podman-compose.mono.yml`, `podman-compose.dev.yml` |
| **`scripts/`** | Bash / Python | Obsidian vault sync (`./scripts/download_brain.sh`), Dropbox sync (`./scripts/sync_dropbox.sh`), dev mode and layout switching (`./scripts/dev.sh`), SilverBullet libraries (`scripts/silverbullet-libs.sh`), and secret-guard git hooks. | `scripts/README.md`, `scripts/git-hooks/pre-commit` |
| **`hermes`** / **`silverbullet`** (services) | Official container images, pinned by digest | Hermes Agent (Gemini) gateway on `:8642` over the vault (`data/second-brain/`), state in `data/database/hermes-mds/`; SilverBullet web editor over the same vault on `127.0.0.1:3010`, libraries installed by `scripts/silverbullet-libs.sh`. Not code in this repo. | `podman-compose.yml` |

---

## ⚙️ 3. Development Environment & Host Rules

- **Rust**: the stable toolchain (`life-manager/mise.toml`: `rust = "stable"`); the workspace declares `rust-version = "1.89"` (`edition = "2024"`, `resolver = "3"`), and both Dockerfiles build with `rust:1.95`.
  - Avoid crate features requiring `cmake` or `clang`/`bindgen`/`aws-lc-sys` (use `rustls` with `ring` or system OpenSSL; never enable `rmcp` `auth-client-credentials-jwt`).
  - Use `sqlx::migrate!("../../migrations")` + runtime `sqlx::query` / `sqlx::query_as` (`FromRow`) rather than compile-time `sqlx::query!` macros.
- **Node.js & pnpm**: the pnpm workspace root is `life-manager/` (there is no `package.json` at the repository root). `cd life-manager && mise install` installs Node `24`, **`pnpm@10.34.7`** and Rust stable from `mise.toml`, after which plain `pnpm` is the pinned version (`"packageManager": "pnpm@10.34.7"`, `engines.node >= 22.12.0`, `typescript: "~5.8.3"`). Without mise, use `corepack pnpm@10.34.7` (Node ≤ 24; corepack is not bundled with Node ≥ 25) or `npx -y pnpm@10.34.7`. Never use an unpinned `pnpm`. On Node ≥ 25 the web test suite needs `NODE_OPTIONS=--no-experimental-webstorage` (Node's built-in `localStorage` shadows jsdom's).
- **Containers**: Rootless `podman` & `podman-compose`. PostgreSQL 16 (`127.0.0.1:5432`) and Redis 7 (`127.0.0.1:6379`) are published on loopback only. The server containers (the 10 `hermes-<service>` containers on `127.0.0.1:8101`–`8110`, or the monolith `hermes-server`), `hermes-edge`, `hermes` and the dev `web` service use the host network; in the split stack `hermes-edge` (`:8080`) is the only one listening on the LAN. `PORT_PREFIX` (one digit, 1–5, in `.env`) moves every host port of the stack. Enable `systemctl --user enable --now podman-restart.service` once so `restart: unless-stopped` containers come back after a reboot.
- **Python**: Python `3.10+` for `crawlers/` and `scripts/git-hooks/pre-commit`.

---

## 🚀 4. Common Commands & Workflows

### 4.1. Infrastructure & Container Stack (Podman)

From the repository root (a `.env` is required: the `hermes` service reads it with `env_file`, so start with `cp .env.example .env`):
```bash
# Start PostgreSQL 16 (pgvector) and Redis 7 for local development
podman-compose up -d postgres redis

# Build and start everything: postgres, redis, the 10 hermes-<service> containers, hermes-edge (:8080),
# hermes, silverbullet-libs, silverbullet
podman-compose up -d

# Check container health and status; ask the platform for the health of every service
podman-compose ps
curl http://localhost:8080/api/health/services

# Tail one service's logs (hermes-platform, hermes-sync, hermes-todos, ..., hermes-intelligence, hermes-edge)
podman-compose logs -f hermes-platform

# Stop stack
podman-compose down

# After setting PORT_PREFIX (8080 -> 18080, 5432 -> 15432, 8101-8110 -> 18101-18110, ...) in .env
podman-compose up -d --force-recreate
```

The stack has three layouts, switched with `./scripts/dev.sh` (each switch first removes the containers the target layout doesn't define, which podman-compose 1.6's `--remove-orphans` can't do; postgres, redis, hermes and silverbullet keep running):
```bash
# Release split stack (podman-compose.yml): one container per domain behind hermes-edge
./scripts/dev.sh release

# Rollback: the same release image as the all-in-one monolith hermes-server
# (podman-compose -f podman-compose.yml -f podman-compose.mono.yml; split services parked under profile `split`)
./scripts/dev.sh mono

# Dev mode (podman-compose.yml + podman-compose.dev.yml): the monolith runs from life-manager/backend under
# watchexec (rebuild + restart on save; first start compiles everything, about two minutes, later rebuilds take
# seconds); `web` is the Vite dev server with HMR on http://localhost:${PORT_PREFIX}5173, proxying /api and /mcp
# to it; the split services are parked under profile `split`
./scripts/dev.sh

# Follow the hermes-server and web logs; any other argument goes to podman-compose with the dev files
./scripts/dev.sh logs

# Only the Hermes Agent and SilverBullet (plus the one-shot silverbullet-libs): no app, postgres or redis,
# and no layout switch, so nothing else is started or removed. Extra arguments go to `up -d`.
./scripts/dev.sh --hermes
```
- A plain `podman-compose up -d` while the monolith (`hermes-server`) is still running leaves it holding the web port, so the edge can't start: switch with `./scripts/dev.sh release`.
- A migration applied by a newer image makes older images refuse to start on that database. To roll back, run `./scripts/dev.sh mono` with the same (new) image instead of an older one.
- Never run `podman-compose -p <other name> down` on these files: `hermes`, `silverbullet`, `silverbullet-libs`, `hermes_os_postgres`, `hermes_os_redis` and `hermes_os_server` have fixed container names, so another project name still removes the real containers.

### 4.2. Rust Backend (`life-manager/backend/`)

Working directory: `life-manager/backend`
```bash
# Typecheck all 5 workspace crates (domain, kit, life-ops, intelligence, server)
cargo check --workspace

# Run unit and integration tests across workspace (needs a reachable Postgres, see below)
cargo test --workspace

# Run the monolith locally (every domain in one process, http://127.0.0.1:8080; loads the repository-root .env)
cargo run --bin server

# Other modes of the same binary: one service (platform, sync, todos, routines, goals, courses, finance,
# dashboards, servers, intelligence), apply migrations and exit, print the edge Caddyfile
cargo run --bin server -- serve todos
cargo run --bin server -- migrate
cargo run --bin server -- caddy-routes

# Regenerate life-manager/infra-deploy/Caddyfile after changing the routing in crates/server/src/topology.rs
WRITE_CADDYFILE=1 cargo test -p hermes-server committed_caddyfile
```

The tests create throwaway databases (`hermes_test_<uuid>`) on the Postgres in `DATABASE_URL` and read only the process environment, not `.env`. Use a disposable container:
```bash
podman run -d --rm --name hermes_test_pg -p 127.0.0.1:25433:5432 -e POSTGRES_USER=hermes -e POSTGRES_PASSWORD=hermes -e POSTGRES_DB=hermes_os docker.io/pgvector/pgvector:pg16
DATABASE_URL=postgres://hermes:hermes@127.0.0.1:25433/hermes_os cargo test --workspace
podman stop hermes_test_pg
```
The OpenAPI test in `crates/server/src/openapi.rs` rewrites `life-manager/packages/api-client/openapi.json` whenever it no longer matches the API (always with `WRITE_OPENAPI_JSON=1`). Commit that file and regenerate the TypeScript client with `pnpm --filter @hermes/api-client codegen`.

Backend settings (environment, or the repository-root `.env`; relative paths are resolved from the folder holding `.env`):
- `HERMES_SERVER_HOST` / `HOST` (bind address, default `0.0.0.0` for the monolith, `127.0.0.1` for `server serve`), `PORT` / `HERMES_SERVER_PORT` (the monolith's or the edge's port, default `8080`), `DATABASE_URL`, `REDIS_URL`.
- Process layout: `EVENT_BUS` (`local`, the monolith's default, or `redis`, the default of `server serve`), `DB_MAX_CONNECTIONS` (pool size; 16 for the monolith, 3–6 per service, 47 for all ten), `DB_ROLE` (role a process `SET ROLE`s to; a service defaults to `svc_<name>`, the monolith to none; `none` opts out), `HERMES_SERVICE_PORT` (a service's port, default `${PORT_PREFIX}8101`–`8110`), `HERMES_INTERNAL_TOKEN` (the service token, `plm_svc_` + at least 32 characters; default: the one migration `0005` generated into `internal_service_secret`), `SVC_<SERVICE>_URL` (where the other services reach one service; then `UP_<SERVICE>`, the edge upstreams `podman-compose.yml` sets, then `http://127.0.0.1:${PORT_PREFIX}81NN`).
- `STATIC_DIST_DIR` (`life-manager/apps/web/dist` in `.env.example`, `/app/apps/web/dist` in the container), `SECOND_BRAIN_DIR`, `YOUTUBE_LISTS_DB`, `YOUTUBE_LISTS_NOTES_DIR`.
- `HERMES_GATEWAY_URL` (default `http://127.0.0.1:8642/v1`), `HERMES_API_KEY` (gateway bearer key; `HERMES_GATEWAY_API_KEY` overrides it), `HERMES_GATEWAY_TIMEOUT_SECS` (chat request timeout before the `offline_mock` fallback, default `300`).
- The Guild (intelligence and the monolith; `podman-compose.yml` passes them through its `x-champion-env` block and sets the two paths itself): `PLM_MCP_TOKEN` (the shared MCP identity, `plm_mcp_` + 64 hex; the main Hermes profile sends it to `/mcp`, and its calls run under the guild policy; empty = `/mcp` refuses MCP tokens), `PLM_MCP_URL` (the app's `/mcp` as the `hermes` container reaches it, written into each champion's `config.yaml`; default the edge, `http://127.0.0.1:${PORT_PREFIX}8080/mcp`), `HERMES_PROFILES_DIR` (where champion profiles are written, Hermes' `hermes-mds/profiles/`), `HERMES_MAIN_CONFIG` (the main profile's `config.yaml`, read only to copy its model block into champions), `HERMES_CHAMPION_MODEL` / `HERMES_CHAMPION_PROVIDER` (the model when the main config can't be read), `GEMINI_API_KEY` (written literally into each champion's `.env`, because Hermes doesn't expand `${VAR}` in a profile `.env`).
- Character gallery: `HERMES_PIXELATOR_SCRIPT` (run another copy of `pixelate.mjs` instead of the one compiled into the server, e.g. while editing it). The pixelator needs `node` on `PATH`; the release image copies it from the web-builder stage and `Dockerfile.dev` from `node:24-slim`. Character jobs share `NANOBANANA_API` and `NANOBANANA_DAILY_LIMIT` with the monster generator (a character takes 8 generations: reference, portrait and 6 poses).
- `HERMES_ADMIN_USER`, `HERMES_ADMIN_PASSWORD`, `HERMES_BOOTSTRAP_PAT`, `REQUIRE_WEB_LOGIN`, `PUBLIC_BASE_URL` (default `http://127.0.0.1:8080`; the server URL put in the companion pairing QR, and an allowed Host), `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`.
- `FX_API_URL`, `QUOTE_API_URL` (legacy finance quote/FX sources, used only when market data is off), `SERVER_PROBER_INTERVAL_SECS` (default `60`, minimum `5`).
- Market data (the finance service's background role, also in the monolith; `podman-compose.yml` passes the real URLs, each overridable, and an empty value disables that feed; tests always run with them off or pointed at mocks): `MARKET_DATA_URL` (Yahoo Finance chart API base, e.g. `https://query1.finance.yahoo.com`: candles, dividends, splits, prices, `BRL=X`, `^BVSP`, `^GSPC`), `BCB_SGS_URL` (Banco Central SGS, `https://api.bcb.gov.br`: CDI series 12, IPCA series 433), `TESOURO_PRICES_URL` (Tesouro Transparente's Tesouro Direto price CSV, read once a day), `MARKET_REFRESH_SECS` (default `900`; outside an exchange's hours a symbol is fetched once, 30 minutes after the close).
- AI monster generator (`POST /api/game/generate`, read by the intelligence service and the monolith; `podman-compose.yml` passes them to `hermes-intelligence` and `hermes-server`): `NANOBANANA_API` (the Google key; unset means the endpoint answers 503 `not_configured`), `NANOBANANA_MODEL` (default `gemini-2.5-flash-image`), `NANOBANANA_ENDPOINT` (one `generateContent` URL used instead of the defaults, `{model}` filled in), `NANOBANANA_DAILY_LIMIT` (default `60` generations per process per UTC day; a failed generation gives its slot back). Without `NANOBANANA_ENDPOINT` every key goes to the Gemini API (`generativelanguage.googleapis.com`) first and falls back once to Vertex AI express mode (`aiplatform.googleapis.com`) when that refuses the key or model. The key stays on the server: it is never logged, returned or quoted in an error.

### 4.3. TypeScript Monorepo (`packages/*` & `apps/*`)

From `life-manager/`:
```bash
# Install the pinned toolchain (node 24, pnpm 10.34.7, rust stable) from mise.toml
mise install

# Install workspace dependencies with locked pnpm version
pnpm install

# Typecheck, test, and build all workspace packages/apps
pnpm -r typecheck
pnpm -r test
pnpm -r build

# Start Web SPA Vite HMR dev server (http://127.0.0.1:5173, proxies /api & /mcp to HERMES_API_PROXY_TARGET, default :8080)
pnpm --filter @hermes/web dev

# Start Mobile Companion Vite dev server (http://127.0.0.1:5174)
pnpm --filter @hermes/mobile dev
```
Without mise, prefix the same commands with `corepack pnpm@10.34.7` (Node ≤ 24) or `npx -y pnpm@10.34.7` instead of `pnpm`.

E2E suite (`life-manager/e2e/`, a separate pnpm workspace; install it on its own):
```bash
cd life-manager/e2e
pnpm install
# Playwright uses /usr/bin/google-chrome unless CHROME_PATH says otherwise
CHROME_PATH=/usr/bin/chromium npx playwright test tests/tier1/area-a-repo-infra.spec.ts --reporter=line
node run-e2e.mjs --tier 1
```
Specs that start a backend take `DATABASE_URL` / `REDIS_URL` from the environment; point them at throwaway services, never at your real database. The harness starts the monolith (`server` without arguments); `E2E_BACKEND_BIN` and `E2E_WEB_DIST_DIR` point it at another binary and web build (e.g. a frozen release build). See `life-manager/e2e/TEST_INFRA.md`.

### 4.4. Obsidian Vault & Dropbox Sync

From the repository root:
```bash
# Synchronize private Obsidian vault into gitignored data/second-brain/
./scripts/download_brain.sh

# Compare local data/ with Dropbox via rclone, changing nothing
./scripts/sync_dropbox.sh check

# Make Dropbox match data/, or bring newer Dropbox files into data/ (there is no default action)
./scripts/sync_dropbox.sh push
./scripts/sync_dropbox.sh pull
```

### 4.5. Hermes Agent & SilverBullet (containers)

From the repository root:
```bash
# Hermes Agent (official nousresearch/hermes-agent image) and the SilverBullet vault editor
podman-compose up -d hermes silverbullet

# Chat with Hermes in the terminal (the image shim runs it as the hermes user)
podman exec -it hermes hermes

# The container reads the whole root .env when created: recreate it after editing .env
podman-compose up -d --force-recreate hermes

# Stop it before ./scripts/sync_dropbox.sh push|pull (its SQLite stores are open while it runs)
podman-compose stop hermes
```

---

## 📐 5. Code Standards & Architecture Guidelines

### 5.1. Rust Backend Guidelines (`life-manager/backend/`)
- **Crate Boundaries**:
  - `hermes-domain`: Pure domain structs/enums, `UUIDv7` identifiers, `i64` integer cent money values, `rust_decimal::Decimal` quantities/rates, `utoipa::ToSchema` types, broadcast event payloads (`SystemEvent`) and the service-to-service types (`InternalEvent`, MCP tool and undo requests).
  - `hermes-kit`: what every server process shares, monolith or service: env helpers and the Postgres pool (`DB_MAX_CONNECTIONS`), the embedded migrations, JSON errors, PAT / web-session verification and the auth middleware, the request guard (`src/request_guard.rs`: Host allowlist, cross-site guard, CORS allowlist), the event bus (`src/events.rs`), `GET /healthz`, graceful shutdown, the `Service` list (`src/service.rs`: names, ports, internal URLs, roles), table ownership (`src/ownership.rs`), `SET ROLE` (`src/db_role.rs`) and the service token and client (`src/internal.rs`).
  - `hermes-life-ops`: PostgreSQL + `pgvector` repositories, operator login and `SHA-256` PATs (`plm_pat_...`), 8-table mobile delta sync (`sync_change_log`), concurrent Tokio TCP (`3s`)/HTTP (`4s`) Server Prober, Obsidian Markdown export, **strictly read-only** (`SQLITE_OPEN_READ_ONLY`) `youtube-lists.sqlite` imports, the domain side of the MCP tools (`src/mcp_tools.rs`), undo (`src/undo/`), cross-domain ports (`src/ports.rs`) and the derived-data workers (`src/workers.rs`).
  - `hermes-intelligence`: `hermes gateway` (`HERMES_GATEWAY_URL`, `X-Hermes-Session-Key`) streaming client with deterministic `offline_mock` fallback when `:8642` is offline or a request outlasts `HERMES_GATEWAY_TIMEOUT_SECS`, native Rust `/mcp` server (`rmcp`) exposing all 7 Life Ops domains under 3-tier write autonomy (`READ`, `IMMEDIATE_UNDO`, `REQUIRE_APPROVAL`; it keeps the catalog, the gate, approvals and the undo journal), the Guild (`src/gateway_client.rs`: every gateway call with its `GatewayTarget`, `/p/<profile>` and key; `src/quests.rs`: quest board, dispatcher with capacity and backoff, cron and webhook triggers; `src/runs.rs`: one follower per active run reading `/v1/runs/{id}/events` with resume, re-attached at startup, the run controls and the tool→verb table; `src/guild.rs`: `/api/guild/state` and the guild policy; `src/gateway_sessions.rs`; `src/champions.rs`: profile provisioning; `src/council.rs`; `src/recruit.rs`; `src/test_gateway.rs`: the mock gateway for tests), vault watcher, companion, and the top-bar game: `src/game.rs` (the `game_assets` sprite sheets, their PNG validation and the four built-in monsters seeded at startup from `assets/game/monsters/`) and `src/game_ai.rs` (the AI monster generator, and `generate_image()` shared with the gallery). The character gallery is `src/gallery.rs` (service, job worker, seeding of the 18 placeholder looks from `assets/guild/characters/`), `src/gallery_ai.rs` (prompts) and `src/pixelator.rs` with `pixelator/` (`pixelate.mjs` and a copy of the codixel `pixel.js`, MIT, spoken to with JSON over stdin/stdout).
  - `hermes-server`: the `server` binary (`src/main.rs`: monolith, `serve <service>`, `migrate`, `caddy-routes`), each service's routes (`src/routes/`, plus `/internal/*`), the topology (`src/topology.rs`: path prefixes, background roles, the generated Caddyfile), OpenAPI, and `tower-http::services::ServeDir` static hosting over `STATIC_DIST_DIR` (`life-manager/apps/web/dist`) with SPA `index.html` fallback (the platform service, or the monolith).
- **Services** (`podman-compose.yml`, one shared Postgres):
  - Each path prefix belongs to exactly one service (`crates/server/src/topology.rs`); the platform also answers unknown `/api/*` (JSON 404) and the SPA. `hermes-edge` routes by path from the generated `life-manager/infra-deploy/Caddyfile`, streams SSE unbuffered (platform and intelligence) and answers `/internal/*` and `/healthz` with 404. Auth, the request guard and the JSON 404s run inside every service (the edge passes `Host`, `Origin` and `Sec-Fetch-*` through), so `/api/sync/*` without a PAT gets a 401 from whichever service receives it.
  - Every service reads every table but writes only the ones it owns (`crates/kit/src/ownership.rs`). Postgres enforces it: migration `0005_service_roles.sql` creates 10 `NOLOGIN` roles `svc_<name>` with `SELECT` on all tables and `INSERT`/`UPDATE`/`DELETE` on the owned tables and their sequences; services connect as `hermes` and `SET ROLE` (`DB_ROLE`). Exceptions: `svc_sync` writes the 8 mobile-replicated tables in one transaction; every role may update the last-used columns of `api_tokens`/`web_sessions`; the sync trigger functions are `SECURITY DEFINER`; foreign-key cascades run as the table owner. If the migrating user lacks `CREATEROLE`, the roles are skipped with a `WARNING` and the split services refuse to start unless `DB_ROLE=none` (`podman-compose.yml` sets `DB_ROLE` per service; the compose Postgres user is a superuser, so the roles exist there).
  - **A new table needs an entry in `crates/kit/src/ownership.rs` and, in its migration, `INSERT, UPDATE, DELETE` grants (and sequence grants) for its owner's role; the tests compare the grants, the code's write statements and the map, and fail otherwise.** The map has 54 tables (migration `0010` added `market_candles`, `market_series`, `market_events`, `benchmark_rates`, `tesouro_prices`, `portfolio_transactions` and `portfolio_import_batches`, owned by finance); the newest (`game_assets` from `0006`; `agent_quests`, `session_meta`, `guild_policy`, `guild_councils`, `guild_council_turns` from `0007`–`0008`; `game_asset_sources`, `gallery_credits`, `gallery_credit_log`, `gallery_jobs` from `0009`) belong to intelligence.
  - **Top-bar game API** (`/api/game/*`, intelligence; routes in `crates/server/src/routes/game.rs`): `GET`/`POST /api/game/assets` (list, `?kind=monster`; create from `sheet_png_base64`), `GET`/`PATCH`/`DELETE /api/game/assets/{id}` (built-ins answer 409 to `DELETE`: disable them or replace their art), `GET /api/game/assets/{id}/sheet.png` (ETag from `updated_at`), and `POST /api/game/generate` (`step` `reference` or `pose`; returns one PNG and `remaining_today`; 503 without `NANOBANANA_API`, 429 at the daily limit, 502 on provider errors). A monster sheet is a PNG of at most 256 KB with 32×32 frames in 3 rows (idle, hurt, death); the monster queries only return `kind = 'monster'`.
  - **Guild API** (intelligence): `GET /api/guild/state` (knights with state, current run, budget and token bars, approvals, look URLs and `look_builtin`; the queue; visitors, which are the gateway's other recent sessions; capacity; policy), `GET`/`PUT /api/guild/policy`, `POST /api/agents/{id}/dispatch` (200 `{run}` when started, 202 `{quest, run: null}` when queued) and `/quests`, `GET /api/quests[/{id}]`, `PATCH /api/quests/{id}` (`before_quest_id`, resolved against the current queue, or `status: cancelled`; the older `position` index still works), `POST /api/agent-runs/{id}/stop|steer|approval|clarify`, `GET /api/agent-runs/{id}/stream` (SSE), `POST /api/agents/{id}/promote|demote|look`, `POST /api/agents/triggers/{id}/webhook` (`X-Webhook-Secret`), the council (`POST /api/guild/council`, `GET /api/guild/council/{id}`, `POST …/round|conclude|approve`; approved deliverables become quests and the minutes go to the vault, `Reviews/Council/<date>-<slug>.md`) and `/api/hermes/gateway/sessions*` (list, create, rename, pin/folder/archive kept app-side in `session_meta`, delete, messages, fork, `/chat/stream` passthrough, `/recruit`). Run statuses: `queued`, `running`, `waiting_for_approval`, `stopping`, `completed`, `failed`, `cancelled`, `interrupted`; events `knight_run_updated` and `knight_run_activity`. A champion's runs and sessions live in its own profile's store, so every call for it goes to `/p/knight-<slug>/…` with that profile's `API_SERVER_KEY`.
  - **Finance market data and portfolio API** (finance, `crates/server/src/routes/finance.rs`, logic in `crates/life-ops/src/finance/`: `symbols`, `market`, `ledger`, `import`, `portfolio`, `refresh`): `GET /api/finance/market/candles` (`symbol`, `interval` 15m|1d|1wk, `range`), `POST /api/finance/market/refresh` (503 `market_data_disabled` when off), `GET`/`POST /api/finance/transactions`, `GET`/`PATCH`/`DELETE /api/finance/transactions/{id}`, `GET /api/finance/transactions/template.csv`, `POST /api/finance/transactions/import` (`dry_run`, per-ticker `overrides`), `GET /api/finance/transactions/imports`, `DELETE /api/finance/transactions/imports/{batch_id}` (undo), `GET /api/finance/portfolio/positions`, `/history`, `/allocation-history`. `GET /api/finance/assets/{id}/candles` now serves stored candles (`source: 'yahoo'`), synthesising only when nothing is stored. `market/candles` reports `source` as `yahoo` / `tesouro` (data), `pending` (an asset's symbol not fetched yet), `disabled` (market data off) or `none` (fetched or failed, nothing in range); creating or updating an asset and adding a transaction fetch a symbol's history at once when it has none (`backfill_if_missing`), and Stock Cycle shows "FETCHING PRICE HISTORY…" and re-checks every 5 s while a series is `pending`. Ledger rules: Brazilian average cost (a sell keeps the average and books realized P&L), same-day order splits/bonus → buys/transfers in → sells/transfers out → income, base-currency cost at each trade date's USD/BRL, quantity 0 moves the asset to the watchlist (a closed position). Portfolio candles sum the holdings' daily OHLC (high/low are an upper bound); TWR treats buys as inflows, sells as outflows and dividends as income. Events: `portfolio_updated` (`reason` market_refresh|ledger|import). MCP read tools `finance_get_positions` and `finance_get_market_candles`.
  - **Character gallery API** (intelligence, `crates/server/src/routes/gallery.rs`): `GET /api/gallery` (`?kind&status&archetype&look&gender`), `GET`/`PATCH`/`DELETE /api/gallery/{id}`, `/portrait.png`, `/sources/{role}.png` (the raw AI images, kept so re-pixelating is free), `POST /api/gallery/{id}/approve|reject|retire`, `POST /api/gallery/{id}/poses/{pose}/regenerate`, `POST /api/gallery/{id}/repixelate` (`dry_run` previews), `GET`/`POST /api/gallery/credits`, `GET`/`POST /api/gallery/jobs` (402 `insufficient_credits`, 503 `not_configured`), `GET`/`DELETE /api/gallery/jobs/{id}`. Character sheets are served by `/api/game/assets/{id}/sheet.png`. Credits are reserved when a job is queued and refunded when it fails or is cancelled; a look's 16 pose generations cover its 6 initial poses, and past them one credit buys 16 more. One worker runs one job at a time (reference, portrait, six poses, assemble; up to 3 tries per image), resumes after a restart, waits for the next UTC day at the daily limit, and emits `gallery_job_updated`. Knights and visitors wear only approved looks.
  - Cross-domain work goes through the owner: `crates/life-ops/src/ports.rs` (in-process in the monolith, HTTP between services), MCP tools run in the owning service (`POST /internal/mcp/tools`, after the intelligence service applied the autonomy gate), undo runs in the owner (`POST /internal/undo`, 30 undo kinds listed in `crates/life-ops/src/undo/`), `courses_spawn_lab_todo` creates the task through todos, and course quizzes open their session through `POST /api/hermes/sessions`. `/internal/*` accepts only the service token.
  - Events: every service publishes `SystemEvent`s on Redis (`hermes:events:<database>`); the platform fans them into `/api/events/stream`, the one SSE stream the web client keeps open (it refetches everything on reconnect, since delivery is at-most-once), and the knight scheduler listens too. `InternalEvent`s (`hermes:internal:<database>`) drive three workers: goal rollups (goals, `GoalInputsChanged`), study time = sum of ended time sessions (courses, `StudyTimeChanged`) and the daily check-in / weekly review Markdown export (routines, `DailyCheckinChanged`). Each recomputes from the database, in batches of about 0.5 s and fully at startup, so goal progress and study time in readers such as the life score are eventually consistent. Mobile sync feeds the same workers.
  - Mounts: only `hermes-routines` and `hermes-intelligence` mount the vault (read-write); only `hermes-courses` mounts the crawler SQLite and `knowledge-data/` (read-only).
- **Migrations** (`life-manager/backend/migrations/`) are embedded by `sqlx::migrate!` (`crates/kit/src/migrate.rs`). The monolith and `server migrate` apply them at startup; in the split stack the platform does (on a separate connection without `SET ROLE`) and the other services wait until the schema reaches their build's newest migration (with `DB_ROLE=none` every service migrates). `0004_sync_log_commit_order.sql` serializes writes to the 8 synced tables with an advisory lock so `sync_change_log.server_seq` order equals commit order; `0005_service_roles.sql` adds the service roles and the `internal_service_secret` token; `0006` the game assets; `0007_guild_core.sql` the gateway-run columns of `agent_runs`, `agent_quests` and `session_meta`; `0008_guild_champions_council.sql` the guild policy, champion MCP tokens, MCP approval attribution and the council; `0009_character_gallery.sql` the gallery (character kinds of `game_assets`, sources, credits, jobs); `0010_market_data_ledger.sql` market data (candles, series, events, benchmark rates, Tesouro prices), the transactions ledger and import batches, and `portfolio_assets.provider_symbol` / `fi_*`. Once a migration has run, an older binary that doesn't know it fails at startup, so roll back with `./scripts/dev.sh mono` on the same image; going back to an image older than `0004`/`0005` needs the database restored too.
- **MCP approval tiers**: a caller-supplied `tools_policy` (`/mcp` `tools/call`, `POST /api/mcp/call`) can only tighten the effective tier, never loosen it. Knights under `AUTO` still need operator approval for finance writes, `command`/`sql` widget configuration and `command`/`sql` widget creation. `/mcp` maps a `plm_mcp_…` bearer token to an identity: `PLM_MCP_TOKEN` is the shared one (the main Hermes profile: default knights and visitors) and runs under the guild policy (per domain `READ`, `APPROVE` (the default: writes wait for approval) or `AUTO`); a champion's own token runs under that knight's `tools_policy`. Approvals from either, and the gateway's own approval and clarify requests, appear on the Guild's shrine.

### 5.2. Web SPA & Mobile Companion Guidelines (`packages/*`, `apps/*`)
- **100% Client-Side Rendering (CSR)**: Both `apps/web` and `apps/mobile` compile via Vite into pure client-rendered static bundles (`dist/index.html` + hashed assets) with zero SSR runtime.
- **Web layout (`apps/web/src`)**: `app/` (`App.tsx`, `router.tsx`, `shell/`: `AppShell`, `BootGate`, `ActiveTimerBar`, `QuickCaptureModal`, `AuthSettingsModal`), `shared/` (`api/http.ts` fetch helpers and `ApiError`, `api/useEventStream.ts`, which invalidates every query when the SSE stream reconnects, `format.ts`, `number.ts`, `store/appStore.ts`) and `features/<domain>/` for `dashboard`, `todos`, `routines`, `goals`, `courses`, `finance`, `hermes`, `knights`, `companion` and `config`. A feature has an `index.ts` (its public API) and a thin `<Domain>Page.tsx`, and usually `hooks/use<Domain>Data.ts` (queries and mutations), `sections/` (page parts), `components/`, `api.ts` and a model with its tests. `features/dashboard/components/RoomMonitorView.tsx` (about 4,500 lines) has been moved but not split yet.
- **Top-bar game & Config**: `features/companion/game/` is the idle game in a lane above the header's orange shelf: a battle while today's tasks (due or scheduled today, or overdue) are open, one monster each, with the focus timer's task as the target; otherwise a town where Frieren wanders and the buildings unlock with a level derived from completed tasks and focus time. The pure rules live in `game/model.ts`; the lane's expand toggle (80 px to about 150 px, kept in `localStorage`) also enables rooftop perches. `features/config/` is `/config`: tab GAME (monster CRUD against `/api/game/assets`, and the `[✦ GENERATE WITH AI]` wizard in `game/generator/`: reference, pixelate, poses, save), tab GUILD (`guild/GuildPolicyPanel.tsx`), tab GALLERY (`gallery/`: credits, the generate form, live jobs, the filterable grid and the review drawer with per-pose regeneration and re-pixelation) and tab UPLINK (auth, PATs, pairing QR). The wizard pixelates in the browser with the codixel core vendored verbatim under `features/config/codixel/` (`pixel.js`, MIT; don't edit it by hand), loaded lazily with the wizard. The generator's prompts ask for a solid magenta (`#FF00FF`) chroma-key background so white parts of a creature survive background removal, and the hurt flash turns red instead of white when the monster itself is light.
- **The Guild** (`features/knights/`, nav GUILD): `hall/` is a Canvas-2D isometric renderer (`hallModel.ts`: layout built from the roster, BFS paths, wall fade; `simulation.ts`; `renderer.ts`; `sprites.ts`; `GuildHall.tsx`), with status cards, the knight panel (live transcript from `/api/agent-runs/{id}/stream`, STEER / QUEUE / STOP, shrine answers), the visitor panel (chat, end, recruit or hand to a knight), the quest board, the council and the forge (archetype, gender, crest, champion, briefing, look from the gallery). Live updates come from `knight_run_activity` and `gallery_job_updated` on the one SSE stream. `/hermes` (`features/hermes/`) lists the gateway's sessions and streams their chats (`gatewayStream.ts`, `hooks/useGatewayChat.ts`); the old local sessions are a read-only archive there.
- **Frieren popup** (`features/companion/`): `FrierenCompanionController.tsx` renders `CompanionStage` (packages/ui) with `renderPortrait`, which puts `avatar/CompanionAvatarStage.tsx` at the top: a 420×360 stage with the ink-splash backdrop and, when WebGL2 works, `avatar/MeshAvatarView.tsx` (`mesh-avatar-react` pinned to exactly `0.3.0`, loaded with `React.lazy`, its own chunk) playing `@hermes/ui/frieren-mesh/frieren.mavatar` (`avatar/meshAvatarSource.ts`; always pass a `src`, or the player downloads its sample avatar from the internet). Without WebGL2 or after a load error the pixel portrait (`companion-portrait-sprite`) stays. `companionMood.ts` is the pure model (transient surprised / happy > talking > thinking > listening > worried > idle, doze after 5 minutes) fed by `useCompanionMood.ts`: the chat stream (thinking until the first token, then talking; `lipSync.ts` turns the streamed text's vowels into kana for `speakKana`), draft changes (listening), `task_mutated` done events, new undo cards and successful approvals (happy), urgent nudges (`overdue_task`, `server_health`, `pending_approval`, critical severity) or pending approvals (worried), and newly arrived approvals (surprised). Reduced motion: no idle gestures, no hair sway, no pointer follow, no doze motion. The avatar's art and rebuild steps: `packages/ui/src/assets/frieren-mesh/README.md`.
- **Finance charts** (`features/finance/`): `components/TradingChart.tsx` wraps TradingView Lightweight Charts (`lightweight-charts` pinned to `5.3.0`, loaded through a cached `import()` in `components/loadLightweightCharts.ts`, its own chunk; `attributionLogo: false`, credited in the Portfolio and Stock Cycle footers): candles, volume, SMA 20/50, overlay lines, markers, a crosshair readout; privacy mode hides money axes and amounts but not percentages; jsdom tests use `testing/lightweightChartsMock.ts`. `/finance/portfolio` (`PortfolioPage`, `sections/portfolio/`): portfolio value candles with the invested line, TWR vs IBOVESPA / S&P 500 / CDI / IPCA, positions P&L (open and closed; a row opens Stock Cycle with `?symbol=`), weekly allocation drift (no pies), the ledger and the B3 / template import with undo. Stock Cycle reads `/api/finance/market/candles`. With no assets every finance page shows an empty state (IMPORT B3 FILE / IMPORT TEMPLATE / ADD TRANSACTION); the seed roster and the client-side candle synthesiser are gone.
- **Browser → backend only**: web code calls only relative `/api/*` and `/mcp`, never the Hermes gateway or an AI provider. `src/app/architecture.test.ts` fails on absolute URLs in `fetch`/`EventSource` calls, `/v1` gateway paths, port `8642` and provider hosts.
- **Feature boundaries**: a feature imports `shared/` and its own folder, and another feature only through that feature's `index.ts` (`../todos`, never `../todos/api`); `app/` and `main.tsx` also reach features only through `index.ts`; `shared/` never imports `features/` or `app/`; features never import `app/`. `src/app/architecture.test.ts` scans every import and fails on a violation (and on any import of the removed `src/pages`, `src/components`, `src/api`, `src/store`).
- **Tactical FUI Design Language (`REF-02`)**:
  - Enforce `border-radius: 0px` across all panels, buttons, inputs, modals, badges, and charts.
  - Core palette: `#08080B` (carbon ground), `#F87C18` (blaze orange accent), `#F6F6F4` (stark white ink), `#2CE5F2` (cyan telemetry), `#A8F040` (phosphor nominal).
  - Interactive controls maintain a `>= 12px` computed font-size floor; pixel-art sprites (`<CompanionStage />` Frieren, the top-bar game, the Guild's characters) render from `PNG + JSON` descriptors with integer zoom and `image-rendering: pixelated`. The only smooth art is the popup's mesh avatar and its backdrop (marked `data-mesh-avatar` / `data-avatar-backdrop`; `e2e/harness/fui-rubric.ts` skips them).
- **Strict Mobile Scope (`02-companion-app.md`)**: `apps/mobile` exposes **only** `ROUTINES`, `TODOS`, `COMPANION`, and `UPLINK_CONFIG`—never include routes or views for Web-only modules (`03`, `04`, `05`, `09`, `10`, `11`).

### 5.3. Crawlers & Document Contracts (`crawlers/`)
- The YouTube crawlers are run by hand and write SQLite and Markdown directly; there is no queue or scheduler. `youtube-lists` owns `data/database/youtube-lists.sqlite` and the notes in `data/knowledge-data/youtube/`; `youtube-ai` adds its own `ai_*` tables to that database and writes AI notes next to the video notes; `youtube-clean` reads the database read-only and edits your YouTube playlists.
- Backend Course Tracker reads `data/database/youtube-lists.sqlite` strictly via `SQLITE_OPEN_READ_ONLY` (never creating or mutating crawler SQLite files) alongside Markdown notes in `data/knowledge-data/youtube/`.
- `crawlers/template_crawler.py` defines the normalized document schema for future generic web/RSS crawlers (no current crawler uses it):
```json
{
  "id": "urn:source:unique-id",
  "source": "hackernews | rss | pocket | custom",
  "url": "https://example.com/article",
  "title": "Article Title",
  "author": "Author Name",
  "published_at": "ISO-8601 Timestamp",
  "fetched_at": "ISO-8601 Timestamp",
  "raw_content": "<p>Original HTML or text...</p>",
  "clean_content": "Extracted readable Markdown text...",
  "metadata": {
    "tags": ["productivity", "architecture"],
    "language": "en"
  }
}
```

---

## 🔒 6. Privacy, Security & Git Conventions

1. **Strict `data/` Zero-Tracking Privacy**:
   - `data/` (`second-brain/`, `knowledge-data/`, `database/`) holds private Obsidian notes, crawler outputs, and SQLite databases and is ignored via `/data/` in `.gitignore` (`.agents/` is also gitignored).
   - **Never** add, stage, or commit any file inside `data/` (`git ls-files data/` must always output zero lines).
2. **Environment & Secrets**:
   - Secrets belong only in `.env` (gitignored). Never place inline `#` comments on active `KEY=value` lines in `.env` or `.env.example` (bash crawler/sync parsers read everything after `=`).
   - Run `python3 scripts/git-hooks/pre-commit` (or configure `git config core.hooksPath scripts/git-hooks`) to block accidental secret or `.sqlite`/`.db` commits. It also catches `plm_pat_` tokens and the values of `*_PAT` settings in `.env` (`GITHUB_PAT`, `HERMES_BOOTSTRAP_PAT`).
3. **Security Model** (home LAN):
   - Devices on the LAN are trusted: the API needs no login there (`REQUIRE_WEB_LOGIN=false` by default; the phone syncs over the LAN). Set `REQUIRE_WEB_LOGIN=true` for operator login + PATs (then `/api/health/services` needs a login too; `/api/health` stays public).
   - Websites in the operator's browser are kept out by `crates/kit/src/request_guard.rs`, run in every server process on every route: a Host-header allowlist against DNS rebinding (IP literals, `localhost`, single-label names, `.local`/`.lan`/`.home`/`.internal`/`.home.arpa`/`.localhost` names, the `PUBLIC_BASE_URL` host, plus `ALLOWED_HOSTS`; other hosts get a 403 naming `ALLOWED_HOSTS`), a cross-site request guard (`Sec-Fetch-Site`/`Origin`: same-origin, allowlisted origins and native clients without `Origin` pass, other sites get a 403), and CORS limited to the companion's origins (`capacitor://localhost`, `http(s)://localhost`, dev/preview `http://{localhost,127.0.0.1}:{5174,4174}`) plus `CORS_ALLOWED_ORIGINS`. The edge passes `Host`, `Origin` and `Sec-Fetch-*` through unchanged.
   - A dotted hostname (Tailscale `*.ts.net`, DynDNS) must be added to `ALLOWED_HOSTS`; opening the companion dev server from another device needs its origin in `CORS_ALLOWED_ORIGINS`. `podman-compose.yml` passes `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, `PUBLIC_BASE_URL`, `REQUIRE_WEB_LOGIN` and `HERMES_INTERNAL_TOKEN` to every server container, and `HERMES_GATEWAY_TIMEOUT_SECS` to those that call the gateway (platform, intelligence, the monolith).
   - In the split stack only `hermes-edge` listens on the LAN; the services, Postgres and Redis listen on `127.0.0.1`. The MCP approval tiers are applied by the intelligence service before any domain service runs a tool, and table ownership is enforced per service by Postgres roles (§5.1), so a bug in one service can't write another domain's tables.
   - **Service token**: `/internal/*` (MCP tool runs, undo) accepts only the `plm_svc_…` token: `HERMES_INTERNAL_TOKEN` when set (at least 40 characters, same value for every process), else the one migration `0005` generated into `internal_service_secret`. Each service checks it itself, because its port is reachable from the host; the edge also answers `/internal/*` with 404. The token also authenticates on `/api/*` (as `auth_type = "service"`). Prefer leaving `HERMES_INTERNAL_TOKEN` unset: the `hermes` container receives every variable of `.env`.
   - **Guild**: champion profiles (`data/database/hermes-mds/profiles/knight-<slug>/`) hold an `.env` with the knight's MCP token, its gateway key and a literal `GEMINI_API_KEY` (mode 600); `scripts/sync_dropbox.sh` never syncs `hermes-mds/**/.env`. The database keeps only SHA-256 hashes of MCP tokens. The image-model key (`NANOBANANA_API`) and `GEMINI_API_KEY` are never logged or returned. Tests must not reach the real gateway (`127.0.0.1:8642` may be an SSH tunnel to a live Hermes) or Gemini.
   - **Known limitation**: the MCP approval tiers only bind an agent confined to MCP. Hermes runs on the host network with a terminal and the REST API needs no login on the LAN, so a prompt-injected Hermes could still call the REST API directly (approve endpoints, command widgets). It also receives `.env` (`env_file`), including `DATABASE_URL` and the Postgres password, and Postgres on `127.0.0.1` is reachable from the host network, so neither the service token nor the database roles confine it. PAT scopes are stored but not enforced.
4. **Commit Messages**:
   - Follow **Conventional Commits** (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
5. **Verification Before Completion**:
   - Before concluding changes, verify `cd life-manager/backend && cargo check --workspace && cargo test --workspace` (with `DATABASE_URL` set, see §4.2), `cd life-manager && pnpm -r typecheck && pnpm -r test && pnpm -r build` (pnpm `10.34.7`, see §3), and empty `git ls-files data/`.
