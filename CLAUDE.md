# CLAUDE.md

This file provides concise operational guidance when working in this repository. [AGENTS.md](./AGENTS.md) is the authoritative contributor guide, and [life-manager/systems-requirements/README.md](./life-manager/systems-requirements/README.md) holds the v1.0 specifications and visual reference atlas (`REF-01`–`REF-14`).

## What this repo is

**Personal Life Manager** is a personal daily-driver **Second Brain & Life Operations** monorepo. The app's code lives under `life-manager/`; the compose files, `scripts/`, `crawlers/`, `sub-systems/`, `documentation/` and `data/` sit at the repository root. Internal identifiers keep the `hermes` prefix of its former name `HERMES // OS` (`hermes-*` crates and containers, `@hermes/*` packages, `HERMES_*` settings, the `hermes-os` compose project, whose volumes hold the database: never rename it); *Hermes* alone means the AI agent.

1. **`life-manager/backend/` (Rust 2024 Cargo Workspace)**: 5 crates (`crates/domain`, `crates/kit`, `crates/life-ops`, `crates/intelligence`, `crates/server`; packages `hermes-domain`, `hermes-kit`, `hermes-life-ops`, `hermes-intelligence`, `hermes-server`) powered by Axum, Tokio, SQLx (`PostgreSQL 16 + pgvector`), and `Redis 7`. Exposes `/api/*` REST + SSE, `/api/openapi.json` (`utoipa`), a native Rust `/mcp` server (`rmcp`) across 7 Life Ops domains (`dashboards`, `todos`, `routines`, `goals`, `courses`, `finance`, `servers`), a streaming bridge to Nous Research's `hermes gateway` (`HERMES_GATEWAY_URL`, default `http://127.0.0.1:8642/v1`, with deterministic `offline_mock` fallback after `HERMES_GATEWAY_TIMEOUT_SECS`, default 300), and production static SPA hosting over `life-manager/apps/web/dist`, all on one port (`:8080`). `hermes-kit` holds what every process shares (config/pool, migrations, auth, request guard, event bus, `/healthz`, the `Service` list, table ownership, DB roles, the service token). The intelligence crate also holds the top-bar game's sprite sheets (`game_assets`, migration `0006_game_assets.sql`, `/api/game/*`, four built-in monsters seeded at startup) and the AI monster generator (`POST /api/game/generate`: Gemini image model, `NANOBANANA_API` / `NANOBANANA_MODEL` / `NANOBANANA_ENDPOINT` / `NANOBANANA_DAILY_LIMIT`; the key never leaves the server).
2. **One binary, two layouts**: `server` with no arguments is the all-in-one monolith (every route and background job in one process; what `cargo run`, dev mode, the e2e suite and the rollback run). `server serve <service>` runs one domain; `server migrate` applies migrations; `server caddy-routes` prints the edge config. The release stack (`podman-compose.yml`) runs 10 services, `hermes-platform` (auth, SSE stream, health, OpenAPI, SPA), `hermes-sync`, `hermes-todos`, `hermes-routines`, `hermes-goals`, `hermes-courses`, `hermes-finance`, `hermes-dashboards`, `hermes-servers` (prober), `hermes-intelligence` (Hermes chat, knights, vault, companion, game assets, `/mcp`), on `127.0.0.1:${PORT_PREFIX}8101`–`8110`, behind `hermes-edge` (Caddy, pinned by digest), the only LAN-facing port (`0.0.0.0:${PORT_PREFIX}8080`). Path routing lives in `crates/server/src/topology.rs`, which generates `life-manager/infra-deploy/Caddyfile`. Every service publishes its events on Redis; the platform fans them into the one SSE stream. One shared Postgres: each service `SET ROLE`s to its `NOLOGIN` role `svc_<name>` (migration `0005_service_roles.sql`) and may write only the tables it owns (`crates/kit/src/ownership.rs`; sync also writes the 8 mobile-replicated tables). Cross-domain writes, MCP tool runs and undo go through the owning service (`crates/life-ops/src/ports.rs`, `/internal/*` with the `plm_svc_…` service token). The old single `hermes-server` container remains as the rollback (compose profile `mono`).
3. **`life-manager/packages/ui` & `life-manager/packages/api-client`**: Shared `REF-02` `0px` rectilinear Tactical FUI design system (`#08080B` / `#F87C18` / `#F6F6F4`), pixelated `PNG + JSON` sprite renderers (`Frieren` & `Isometric Knights`), and OpenAPI 3.1 TypeScript SDK.
4. **`life-manager/apps/web`**: 100% client-rendered Vite + React 19 Web SPA (`apps/web/dist`) implementing Room Monitor (`/dashboard`, `/monitor`), Hermes Chat (`/hermes`), Agent Studio Knights (`/agents`, alias `/knights`), omnipresent `Cmd+J` Frieren, Todos (`/todos`), Routines (`/routines`), Yearly Goals (`/goals`), Courses (`/courses`), Finance Operator (`/finance`, `/finance/retirement`, `/finance/stock-cycle`), and Config (`/config`). Routing is a hand-written pathname switch in `apps/web/src/app/router.tsx`. `src/` has three layers: `app/` (`App.tsx`, `router.tsx`, `shell/` with `AppShell` etc.), `shared/` (`api/http.ts` fetch helpers, `api/useEventStream.ts`, which invalidates every query when the SSE stream reconnects, `format.ts`, `number.ts`, `store/appStore.ts`) and `features/<domain>/` (`dashboard`, `todos`, `routines`, `goals`, `courses`, `finance`, `hermes`, `knights`, `companion`, `config`), each with an `index.ts` (its public API), a thin `<Domain>Page.tsx`, and usually `hooks/use<Domain>Data.ts`, `sections/`, `components/`, `api.ts` and a model with tests. The header carries a top-bar idle game (`features/companion/game/`: monsters for today's open tasks, a town otherwise, an expand toggle kept in `localStorage`); `/config` (`features/config/`) has GAME (monster sprite sheets and the `[✦ GENERATE WITH AI]` wizard, which pixelates in the browser with the codixel core vendored under `features/config/codixel/`, MIT) and UPLINK (auth, PATs, pairing).
5. **`life-manager/apps/mobile`**: Offline-first Capacitor + Vite React CSR mobile companion app strictly scoped to `ROUTINES`, `TODOS`, `COMPANION`, and `UPLINK_CONFIG` using local SQLite + `UUIDv7` `/api/sync/*` delta sync.
6. **Subsystems & Local Data**: Python `crawlers/` (`youtube-lists`, `youtube-ai`, `youtube-clean`, run by hand), `scripts/`, and `sub-systems/` stay at the repository root, outside `life-manager/`. `data/` (`second-brain/`, `knowledge-data/`, `database/`) is strictly gitignored (`git ls-files data/` must always be empty). In the split stack only `hermes-routines` and `hermes-intelligence` mount the vault (read-write) and only `hermes-courses` mounts the crawler SQLite and `knowledge-data/` (read-only).
7. **Hermes Agent & vault editor (containers)**: [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research) runs from its official image (pinned by digest) as the `hermes` service in `podman-compose.yml` (its gateway is what `HERMES_GATEWAY_URL` points at, `:8642`). It mounts `data/second-brain/` (vault, read-write at `/vault`), `data/knowledge-data/` (read-only at `/knowledge`) and keeps its state in `data/database/hermes-mds/` (`/opt/data`, synced to Dropbox). It receives the whole root `.env` (`env_file`), so secrets are never written into `hermes-mds/`; Hermes strips `GITHUB_TOKEN`/`GH_TOKEN` from its terminal, hence `GITHUB_PAT`. The `silverbullet` service is a web editor over the same vault on `127.0.0.1:3010`; the one-shot `silverbullet-libs` service installs its pinned libraries (`scripts/silverbullet-libs.sh`).
8. **Security model**: built for a trusted home LAN. The API needs no login there (`REQUIRE_WEB_LOGIN=false`); instead `crates/kit/src/request_guard.rs`, run in every server process, blocks what only a website could send (unknown `Host` names, cross-site requests, foreign CORS origins). `/internal/*` accepts only the service token (`HERMES_INTERNAL_TOKEN`, or the one migration `0005` generated), and the edge answers `/internal/*` and `/healthz` with 404. MCP approval tiers can only be tightened by a caller. See AGENTS.md §6 for the details and known limits.

## Commands

### Container infrastructure (repo root)
```bash
cp .env.example .env                  # required: the hermes service reads it (env_file), so `up` fails without it
podman-compose up -d postgres redis   # start PostgreSQL 16 (pgvector) + Redis 7 (on 127.0.0.1) for local dev
podman-compose up -d                  # everything: postgres, redis, the 10 hermes-<service> containers + hermes-edge (:8080), hermes, silverbullet-libs, silverbullet
podman-compose logs -f hermes-platform  # one service's logs: hermes-todos, hermes-intelligence, hermes-edge, ...
curl http://localhost:8080/api/health/services   # health of every service (needs auth when REQUIRE_WEB_LOGIN=true)
podman-compose down
systemctl --user enable --now podman-restart.service   # once: restart `unless-stopped` containers after a reboot
```
`PORT_PREFIX=1` in `.env` (one digit, 1–5) moves every host port of the stack (`8080` → `18080`, `5432` → `15432`, `8101`–`8110` → `18101`–`18110`, ...); recreate with `podman-compose up -d --force-recreate`. The host-run monolith (`cargo run`), the Vite proxy and e2e don't read it (`server serve <service>` does, for its port). Never run `podman-compose -p <other name> down` on these files: `hermes`, `silverbullet` and the other fixed `container_name`s are shared, so it removes the real containers.

### Switching layouts and dev mode (repo root)
```bash
./scripts/dev.sh                      # dev mode: the monolith (hermes-server) rebuilds on save, Vite HMR on :5173; split services parked (profile `split`)
./scripts/dev.sh logs                 # follow hermes-server and web; other args go to podman-compose with both files
./scripts/dev.sh release              # the split stack (podman-compose.yml)
./scripts/dev.sh mono                 # rollback: the release image as the monolith (-f podman-compose.yml -f podman-compose.mono.yml)
```
Each switch first removes the containers the target layout doesn't define (podman-compose 1.6's `--remove-orphans` can't). A plain `podman-compose up -d` while the monolith runs leaves it holding the port: use `./scripts/dev.sh release`. A database migrated by a newer image refuses older images, so roll back with `./scripts/dev.sh mono` on the same image, not an older one.

### Rust backend (`life-manager/backend/`)
```bash
cd life-manager/backend
cargo check --workspace
cargo test --workspace                # needs DATABASE_URL pointing at a Postgres it may create databases in (see below)
cargo run --bin server                # the monolith on http://127.0.0.1:8080, reads the repo-root .env
cargo run --bin server -- serve todos # one service on 127.0.0.1:${PORT_PREFIX}8103 (needs Redis: EVENT_BUS defaults to redis)
cargo run --bin server -- migrate     # apply pending migrations and exit
WRITE_CADDYFILE=1 cargo test -p hermes-server committed_caddyfile   # regenerate infra-deploy/Caddyfile after changing topology.rs
```
`cargo test` reads only the process environment, not `.env`. Use a throwaway database:
```bash
podman run -d --rm --name hermes_test_pg -p 127.0.0.1:25433:5432 -e POSTGRES_USER=hermes -e POSTGRES_PASSWORD=hermes -e POSTGRES_DB=hermes_os docker.io/pgvector/pgvector:pg16
DATABASE_URL=postgres://hermes:hermes@127.0.0.1:25433/hermes_os cargo test --workspace
```
The tests rewrite `life-manager/packages/api-client/openapi.json` when it no longer matches the API (always with `WRITE_OPENAPI_JSON=1`); commit that diff. A test also fails when `life-manager/infra-deploy/Caddyfile` no longer matches `server caddy-routes`.

### TypeScript workspace (`life-manager/` — pnpm pinned at `pnpm@10.34.7`)
```bash
cd life-manager
mise install                          # node 24, pnpm 10.34.7, rust stable (mise.toml); `pnpm` is then the pinned one
pnpm install
pnpm -r typecheck
pnpm -r test
pnpm -r build
pnpm --filter @hermes/web dev         # http://127.0.0.1:5173 (proxies /api, /mcp to HERMES_API_PROXY_TARGET, default :8080)
pnpm --filter @hermes/mobile dev      # http://127.0.0.1:5174
```
Without mise: `corepack pnpm@10.34.7 …` (Node ≤ 24 only; Node ≥ 25 ships no corepack) or `npx -y pnpm@10.34.7 …`. On Node ≥ 25 the web tests need `NODE_OPTIONS=--no-experimental-webstorage`.

### E2E (`life-manager/e2e/`, its own pnpm workspace)
```bash
cd life-manager/e2e && pnpm install
CHROME_PATH=/usr/bin/chromium npx playwright test tests/tier1/area-a-repo-infra.spec.ts --reporter=line   # default browser: /usr/bin/google-chrome
```
Backend-backed specs take `DATABASE_URL` / `REDIS_URL` from the environment; point them at throwaway services. The harness runs the monolith (`server` without arguments); `E2E_BACKEND_BIN` and `E2E_WEB_DIST_DIR` override the binary and the web build.

### Vault & Dropbox sync (repo root)
```bash
./scripts/download_brain.sh
./scripts/sync_dropbox.sh check       # compare only; push/pull must be named (no default action)
```

### Hermes Agent & SilverBullet (repo root)
```bash
podman-compose up -d hermes silverbullet
podman exec -it hermes hermes                         # chat (the image shim drops to the hermes user)
podman-compose up -d --force-recreate hermes          # after editing .env
podman exec hermes hermes gateway stop                # needed for bulk session deletes; `gateway start` after
podman-compose stop hermes                            # stop before ./scripts/sync_dropbox.sh push|pull
```

## Critical Rules & Conventions

- **Toolchain invariants**: Always use pnpm `10.34.7` (`pnpm@10.34.7` via mise, `corepack pnpm@10.34.7`, or `npx -y pnpm@10.34.7`; never an unpinned pnpm) and `typescript: "~5.8.3"`. Avoid Rust crate features requiring `cmake` or `clang`/`aws-lc-sys`; use runtime `sqlx::query` / `sqlx::query_as` + `sqlx::migrate!`.
- **Read-only crawler boundary**: The backend opens `data/database/youtube-lists.sqlite` strictly with `SQLITE_OPEN_READ_ONLY`—never mutate crawler SQLite files from the backend. (The crawlers own that file: `youtube-lists` writes it, `youtube-ai` adds its own `ai_*` tables, `youtube-clean` only reads it.)
- **Tactical FUI & Mobile scope**: Enforce `border-radius: 0px` everywhere and `>= 12px` interactive font sizes; keep `apps/mobile` strictly limited to `ROUTINES`, `TODOS`, `COMPANION`, and `UPLINK_CONFIG`.
- **Pixel art**: sprites are `PNG + JSON` descriptors drawn with integer zoom and `image-rendering: pixelated`. For new pixel art (sprites, monsters, props), the codixel skill is installed at user level (`~/.claude/skills/codixel`).
- **Web feature boundaries** (`apps/web/src`): a feature (`features/<domain>/`) imports `shared/` and its own folder, and other features only through their `index.ts` (`../todos`, never `../todos/api`); `shared/` never imports `features/` or `app/`; features never import `app/`. `app/architecture.test.ts` enforces this.
- **Table ownership**: every table belongs to one service. A new table needs an entry in `crates/kit/src/ownership.rs` and, in its migration, `INSERT, UPDATE, DELETE` grants (plus its sequences) for the owner's role `svc_<name>`; the tests fail otherwise. Other domains change it through the owner (`crates/life-ops/src/ports.rs`, `/internal/*`, or an internal event), never with their own SQL writes.
- **Privacy & Git**: Never track or stage anything under `data/` (`git ls-files data/` must be empty). Secrets belong in `.env` (no inline `#` comments on active `KEY=value` lines); follow Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
