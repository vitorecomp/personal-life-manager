# 🧠 Personal Life Manager (Second Brain)

**Personal Life Manager** is a personal daily-driver **Second Brain & Life Operations** system combining a multi-crate **Rust** backend (`Axum` + `SQLx` + `pgvector` + `/mcp`), a 100% client-rendered **React 19 Tactical FUI Web SPA**, an offline-first **Capacitor SQLite Mobile Companion**, Nous Research **`hermes gateway`** intelligence, and **Python crawlers** you run by hand.

*Hermes* on its own is the AI agent ([Hermes Agent](https://github.com/NousResearch/hermes-agent), the `/hermes` chat). Internal identifiers keep the `hermes` prefix from the system's former name: the `hermes-*` crates and containers, the `@hermes/*` packages, `HERMES_*` settings and the `hermes-os` compose project (its volumes hold the database, so it is never renamed).

---

## 🏗️ Ecosystem Architecture

```mermaid
flowchart TD
    subgraph Clients["1. Tactical FUI Clients (pnpm@10.34.7)"]
        WEB["apps/web\n100% CSR React 19 SPA\n(/dashboard, /monitor, /hermes, /agents, ...)"]
        MOB["apps/mobile\nCapacitor Offline SQLite Companion\n(ROUTINES, TODOS, COMPANION, UPLINK_CONFIG)"]
        UI["packages/ui & packages/api-client\nREF-02 0px FUI + OpenAPI 3.1 SDK"]
    end

    EDGE["hermes-edge (Caddy, :8080)\nthe only LAN port: routes by path, streams SSE,\n404 for /internal/* and /healthz"]

    subgraph Backend["2. Rust services (life-manager/backend/, one server binary, 127.0.0.1:8101-8110)"]
        PLAT["hermes-platform\nauth, SSE event stream, health,\nOpenAPI, static SPA"]
        DOM["hermes-sync, -todos, -routines, -goals,\n-courses, -finance, -dashboards, -servers\n(one per Life Ops domain)"]
        INT["hermes-intelligence\nHermes chat, /mcp, the Guild,\nvault watcher, companion,\ngame assets, character gallery"]
    end

    subgraph AI["3. AI Gateway"]
        HG["Nous Research hermes gateway\n(:8642/v1 + offline_mock fallback)"]
    end

    subgraph Storage["4. Persistence & Private Vault"]
        PG[("PostgreSQL 16 + pgvector (:5432)\none database, one role per service\n(svc_name writes only its own tables)")]
        RD[("Redis 7 (:6379)\ncache + event bus")]
        DATA[("data/ (gitignored)\nsecond-brain/ | knowledge-data/ | database/")]
    end

    subgraph Capture["5. Ingestion & Automation"]
        CR["crawlers/\nyoutube-lists, youtube-ai, youtube-clean"]
        SC["scripts/ & sub-systems/\ndownload_brain.sh, sync_dropbox.sh"]
    end

    UI --> WEB
    UI --> MOB
    WEB <--> EDGE
    MOB <--> EDGE
    EDGE --> PLAT
    EDGE --> DOM
    EDGE --> INT
    INT -- "/internal/* (service token)" --> DOM
    INT <--> HG
    PLAT <--> PG
    DOM <--> PG
    INT <--> PG
    DOM -- "publish events" --> RD
    INT -- "publish events" --> RD
    RD -- "SSE fan-in" --> PLAT
    DOM -- "routines: vault (rw)\ncourses: crawler data (ro)" --> DATA
    INT -- "vault (rw)" --> DATA
    CR --> DATA
    SC --> DATA
```

The same binary also runs every domain in one process (`server` without arguments, the
`hermes-server` container): that monolith is what dev mode, the e2e suite and the rollback use.

---

## 📂 Repository Structure

| Module | Description | Quick Link |
| :--- | :--- | :--- |
| **`life-manager/backend/`** | Multi-crate Rust 2024 workspace (`domain`, `kit`, `life-ops`, `intelligence`, `server`) serving `/api/*`, `/mcp`, and `life-manager/apps/web/dist`. One `server` binary, run as 10 per-domain services behind the edge or as one monolith. | [Contributor Guide](./AGENTS.md) |
| **`life-manager/packages/`** | `@hermes/ui` (`REF-02` `0px` Tactical FUI components, HUD loaders, charts, pixel-art sprites) & `@hermes/api-client` (OpenAPI 3.1 SDK). | [Architecture Spec](./life-manager/systems-requirements/01-architecture-and-tech-stack.md) |
| **`life-manager/apps/web/`** | 100% client-rendered Vite + React 19 Web SPA across Modules `03`–`11` (`/dashboard`, `/monitor`, `/hermes`, `/agents`, `/todos`, `/routines`, `/goals`, `/courses`, `/finance`, `/finance/retirement`, `/finance/stock-cycle`), `/config`, and the top-bar idle game. | [System Specs](./life-manager/systems-requirements/README.md) |
| **`life-manager/apps/mobile/`** | Capacitor + Vite React CSR offline-first mobile companion scoped strictly to `ROUTINES`, `TODOS`, `COMPANION`, and `UPLINK_CONFIG`. | [Companion Spec](./life-manager/systems-requirements/02-companion-app.md) |
| **`crawlers/`** | Python ingestion tools (`youtube-lists`, `youtube-ai`, `youtube-clean`), run by hand, and a template for future crawlers. | [Explore Crawlers](./crawlers/README.md) |
| **`life-manager/infra-deploy/`** | The server images, built by podman: multi-stage release `Dockerfile` and dev `Dockerfile.dev` (Rust + watchexec), the edge `Caddyfile` (generated from the backend's topology), plus `initdb/`. The stack itself is the root `podman-compose.yml` (plus `podman-compose.mono.yml` for the monolith rollback and `podman-compose.dev.yml` for dev mode). | [View Deploy Specs](./life-manager/infra-deploy/README.md) |
| **`scripts/`** | Helpers for Obsidian vault sync (`download_brain.sh`), Dropbox rclone sync (`sync_dropbox.sh`), dev mode and layout switching (`dev.sh`), SilverBullet libraries (`silverbullet-libs.sh`), and git secret hooks. | [Explore Scripts](./scripts/README.md) |
| **`sub-systems/`** | Standalone sub-systems, automated bots, and simulation tools (`auto-players`, `satisfatory-plan`). | [Explore Sub-Systems](./sub-systems/README.md) |
| **`documentation/`** | Conceptual architecture overview and Second Brain CODE methodology notes. | [View Docs](./documentation/README.md) |
| **`hermes`** / **`silverbullet`** *(services)* | Hermes Agent (Nous Research) gateway on `:8642` over the vault, and the SilverBullet web editor over the same vault on `127.0.0.1:3010`. Official images, not code in this repo. | [Hermes & SilverBullet](#hermes-agent--silverbullet) |
| **`data/`** *(gitignored)* | Zero-tracked local storage: `second-brain/` (Obsidian vault), `knowledge-data/` (crawler Markdown, Dropbox only), and `database/` (crawler SQLite, Hermes Agent state in `hermes-mds/`). | Synced via `./scripts/download_brain.sh` and `./scripts/sync_dropbox.sh push` / `pull` |

---

## ⚡ Quickstart

### Option A — Unified Container Stack (`Podman`)
```bash
# 1. Create .env (required: the hermes service reads it whole) and sync your Obsidian Second Brain vault
cp .env.example .env
./scripts/download_brain.sh

# 2. Launch everything: PostgreSQL 16 (pgvector), Redis 7, the 10 hermes-<service> containers
#    behind hermes-edge (:8080), the Hermes Agent and SilverBullet (with its one-shot silverbullet-libs helper)
podman-compose up -d
podman-compose ps
```
Open **`http://localhost:8080`** for the Web SPA & REST/MCP server (`http://localhost:8080/api/health`;
`/api/health/services` lists the health of every service). The Hermes Agent needs a model key in
`.env` (`GEMINI_API_KEY`, see below).

`hermes-edge` (Caddy) is the only container listening on all interfaces (host network), so the phone
companion can reach it over the LAN. It routes each path to its service; the services
(`hermes-platform`, `hermes-sync`, `hermes-todos`, `hermes-routines`, `hermes-goals`, `hermes-courses`,
`hermes-finance`, `hermes-dashboards`, `hermes-servers`, `hermes-intelligence`) listen on
`127.0.0.1:8101`–`8110`, and PostgreSQL and Redis are published on `127.0.0.1` only. Follow one
service with `podman-compose logs -f hermes-<service>` (e.g. `hermes-intelligence`). The images of
`hermes-edge`, `hermes`, `silverbullet` and the curl helper are pinned by digest; the comments in
`podman-compose.yml` say how to update them.

The stack can also run as one process. `./scripts/dev.sh mono` switches to the all-in-one monolith
(`hermes-server`, the same release image, through `podman-compose.mono.yml`) and
`./scripts/dev.sh release` switches back. Each switch first removes the containers the target layout
doesn't define, which podman-compose 1.6's `--remove-orphans` can't do. A plain `podman-compose up -d`
while the monolith still runs leaves it holding port 8080, so use `./scripts/dev.sh release` there.
A database migrated by a newer image (this one applies `0004` and `0005`) makes older images refuse to
start, so roll back with `./scripts/dev.sh mono` on the same image rather than an older one. Never run
`podman-compose -p <other name> down` on these files: the fixed container names (`hermes`,
`silverbullet`, ...) make it remove the real containers.

The containers use `restart: unless-stopped`, but after a reboot rootless podman only restarts them
if its restart service is enabled (once per user):
```bash
systemctl --user enable --now podman-restart.service
```

To run the stack next to something already using these ports, set `PORT_PREFIX=1` in `.env` and run
`podman-compose up -d --force-recreate`. That digit goes in front of every host port in
`podman-compose.yml`: `8080` → `18080`, `5432` → `15432`, `6379` → `16379`, `8101`–`8110` →
`18101`–`18110`, `8642` → `18642`, `9119` → `19119`, `3010` → `13010` (and the dev web server `5173` →
`15173`). Use 1–5, since ports stop at 65535. It is also put in front of `POSTGRES_PORT`, `REDIS_PORT`
and `HERMES_SERVER_PORT` overrides, so keep those to 4 digits. It only applies to the compose stack: a
monolith started with `cargo run` still uses the `DATABASE_URL`/`REDIS_URL` from `.env`, the Vite
proxy still defaults to `:8080` and the e2e suite ignores it.

#### Dev mode (hot reload in containers)
```bash
./scripts/dev.sh          # podman-compose -f podman-compose.yml -f podman-compose.dev.yml up -d
./scripts/dev.sh logs     # follow hermes-server and web
./scripts/dev.sh release  # back to the release split stack
./scripts/dev.sh --hermes # only hermes and silverbullet (no app, database or Redis)
```
`podman-compose.dev.yml` runs the monolith instead of the split services (they and the edge are
parked under the `split` profile, so the web port, the knight scheduler and the server prober never
run twice) and adds a Vite server:
- **`hermes-server`** runs from `life-manager/backend` (dev image `life-manager/infra-deploy/Dockerfile.dev`)
  under watchexec: every saved change in `crates/`, `migrations/` or the Cargo files rebuilds and
  restarts it. The first start compiles the whole workspace (about two minutes); later rebuilds take
  seconds. Adding a migration also triggers a rebuild (`crates/kit/build.rs`).
- **`web`** is the Vite dev server with HMR on `http://localhost:5173` (`15173` with `PORT_PREFIX=1`),
  proxying `/api` and `/mcp` to hermes-server. Edits in `life-manager/apps/web` and
  `life-manager/packages/*` show up without a reload. Files that also export non-component constants
  (`app/shell/AppShell.tsx`, `app/router.tsx`, `app/App.tsx`) cause a full page reload instead.

Postgres, Redis, hermes and silverbullet keep running across the switch. Any other `./scripts/dev.sh`
argument is passed to podman-compose with both files (`./scripts/dev.sh ps`, `./scripts/dev.sh restart web`).

### Option B — Local Development (`Cargo` + `Vite HMR` + `Podman DB/Redis`)
```bash
# 1. Start PostgreSQL 16 (pgvector) and Redis 7 containers
podman-compose up -d postgres redis

# 2. Install the toolchain (node 24, pnpm@10.34.7, rust stable from life-manager/mise.toml)
#    and the TypeScript workspace dependencies
cd life-manager
mise install
pnpm install

# 3. Start the Rust backend as the monolith (:8080) and the Vite Web SPA HMR dev server (:5173), each in its own terminal
(cd backend && cargo run --bin server)
pnpm --filter @hermes/web dev
```
Open **`http://localhost:5173`** during active UI development (proxies `/api` and `/mcp` to
`HERMES_API_PROXY_TARGET`, default `http://127.0.0.1:8080`). Without mise, use `corepack pnpm@10.34.7`
on Node ≤ 24 (newer Node ships no corepack) or `npx -y pnpm@10.34.7`. The backend reads the
repository-root `.env`, and relative paths in it are resolved from the repository root. With
`PORT_PREFIX` set, add the prefix to `DATABASE_URL` and `REDIS_URL` in `.env` by hand.

### Hermes Agent & SilverBullet
[Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research runs as the `hermes`
service, using the official image. It reads and writes the vault in `data/second-brain/` (mounted at
`/vault`) and can read the crawler notes in `data/knowledge-data/` (mounted read-only at `/knowledge`).
Its own state (config, memory, sessions, skills) lives in `data/database/hermes-mds/` and goes to
Dropbox with `./scripts/sync_dropbox.sh push`. The model is Gemini, using `GEMINI_API_KEY` from `.env`;
the key is passed as an environment variable and never stored in `hermes-mds/`. The container reads
`.env` when it is created, so recreate it after editing `.env`.

```bash
podman-compose up -d hermes                               # start it
podman exec -it hermes hermes                             # chat in the terminal
podman-compose up -d --force-recreate hermes              # after editing .env
podman-compose stop hermes                                # stop it before syncing Dropbox
git -C data/second-brain diff                             # review its edits before committing
```

To chat from Telegram, create a bot with [@BotFather](https://t.me/BotFather) (`/newbot`), get your
numeric user ID from [@userinfobot](https://t.me/userinfobot), set `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_ALLOWED_USERS` in `.env` and run `podman-compose up -d --force-recreate hermes`. It uses polling,
so no port has to be opened.

To let it manage Notion, create an internal integration at
[notion.so/my-integrations](https://notion.so/my-integrations), set `NOTION_API_KEY` in `.env`,
share the pages or databases it may use with the integration (page menu → **Connect to**) and
run `podman-compose up -d --force-recreate hermes`.

The dashboard is at [http://localhost:9119](http://localhost:9119) (`19119` with `PORT_PREFIX=1`;
this machine only). The model is set in `data/database/hermes-mds/config.yaml`.

To let Hermes use the app's tools (todos, routines, goals, finance... over `/mcp`), give it the shared
MCP identity once: put `PLM_MCP_TOKEN=plm_mcp_<64 hex>` in `.env` (`echo "plm_mcp_$(openssl rand -hex 32)"`),
add an `mcp_servers` entry to `data/database/hermes-mds/config.yaml`, then recreate `hermes` and
`hermes-intelligence`:

```yaml
mcp_servers:
  plm:
    url: http://127.0.0.1:8080/mcp        # 18080 with PORT_PREFIX=1
    headers:
      Authorization: "Bearer ${PLM_MCP_TOKEN}"
```

Its calls then run under the guild policy (Config → GUILD; by default writes wait for your approval).

#### SilverBullet: the vault in the browser
The `silverbullet` service runs [SilverBullet](https://silverbullet.md), a web Markdown editor, over
`data/second-brain/`, so you and Hermes edit the same notes. It understands `[[wikilinks]]` like
Obsidian; Obsidian-only plugins and syntax (Dataview, callouts) are not rendered the same way.

```bash
podman-compose up -d silverbullet
```

On start, the one-shot `silverbullet-libs` service runs `scripts/silverbullet-libs.sh`, which installs
the pinned libraries (Mermaid, LaTeX Math, Silversearch, PDF Viewer, Markdown Prettify, Excalidraw)
and the TreeView plug into the vault's `Library/` when they are missing. To update one,
bump its URL in the script and delete its page in `Library/` (or update it from SilverBullet's
Library Manager). The vault's `.gitignore` lets only Markdown into git, so the library pages are
versioned but their `.plug.js` and other files go to Dropbox: on a new machine run
`./scripts/sync_dropbox.sh pull` (or delete the library pages so they are installed again).

Open [http://localhost:3010](http://localhost:3010) (`13010` with `PORT_PREFIX=1`). It is bound to
localhost only; to reach it from another machine, use an SSH tunnel
(`ssh -N -L 3010:localhost:3010 <host>`, or `ssh -N -L 3010:localhost:13010 <host>` with the prefix).
For the full Obsidian app, install it on each computer and open the vault (or a clone of its
repository) directly.

---

## 🏰 The Guild

`/agents` (alias `/knights`, nav **GUILD**) is where the AI agents work: an isometric guild hall
(`life-manager/apps/web/src/features/knights/`) drawn on a canvas, where each knight is a Hermes Agent
worker. Give a knight a quest and it walks to the war table while the run streams in its side panel;
you can steer it, queue a follow-up or stop it. When it asks for approval or a clarification, it
kneels at the shrine until you answer. Quests wait on the quest board (drag to reorder) and come from
you, cron schedules, webhooks, app events, councils and recruits. The gateway's other sessions
(Telegram, the terminal, `/hermes`) walk in as visitors: open one, chat, end it, recruit it as a new
knight or hand it to an existing one. A council seats 2 to 4 knights at the round table to discuss a
topic; the deliverables you approve become quests and the minutes go to the vault.

Every action goes through the backend, which drives the [Hermes gateway](https://github.com/NousResearch/hermes-agent)
(`/v1/runs` and its events, `/api/sessions`); the browser never talks to Hermes or an AI provider.

- **Knights** (the default) share the main Hermes profile: their own instructions per run, their
  own memory scope, and the shared MCP identity under the guild policy.
- **Champions** (a toggle in the forge, shown with a golden circle and sigil) get their own Hermes
  profile, which the app writes into `data/database/hermes-mds/profiles/knight-<slug>/`, with their
  own MCP token and tool policy. Demoting archives the profile instead of deleting it.

### Character gallery

Config → **GALLERY** keeps every look a knight or visitor can wear. Eighteen built-in looks (five
knight archetypes and four visitor looks, each male and female) come with the app; you buy more
with credits: **1 credit = 1 character with 16 pose generations** (the first 6 poses come out of
those 16, the rest are for redrawing a pose you don't like; one more credit adds 16). Add credits in
the panel, choose how many characters, the archetype or look and the gender, and the server's job
worker draws them one at a time with the same Gemini image model as the monster wizard (a reference,
a portrait, six poses), pixelates them with the codixel core and shows them filling in live. New
looks wait for your review: approve, reject or retire them, rename and tag them, redraw a pose, or
re-pixelate with other settings for free (the raw AI images are kept). Only approved looks can be
worn; pick one in the forge. A failed job gives its credit back; `NANOBANANA_DAILY_LIMIT` still caps
the generations per day.

## 💹 Finance: real prices and your portfolio

The finance service keeps real market data: daily and 15-minute candles, dividends and splits from Yahoo Finance for B3 stocks and FIIs, US stocks and ETFs, crypto (in the currency you trade it in), the dollar rate, IBOVESPA and the S&P 500; CDI and IPCA from the Banco Central; Tesouro Direto prices from Tesouro Transparente. It refreshes every 15 minutes during trading hours (the refresh button forces it). Your holdings come from a transactions ledger: import the **B3 Investor Area** exports (Negociação and Movimentação, XLSX or CSV), fill the **template** (DOWNLOAD TEMPLATE) for US stocks, crypto and other brokers, or add trades by hand; every import shows a preview first, skips duplicates and can be undone. Bank fixed income (CDB, LCI, LCA) grows from the yield you enter (% of CDI, IPCA + X% or fixed), and your statement's value can override it.

`/finance/portfolio` shows your portfolio as value candles with what you invested, your time-weighted return against IBOVESPA, S&P 500, CDI and IPCA, profit and loss per position (cost at each trade date's dollar rate), allocation drift against your targets, and the ledger. Stock Cycle charts any asset or basket with volume, moving averages and dividend/split markers. Charts by [TradingView Lightweight Charts™](https://www.tradingview.com/). To turn a feed off, set its URL (`MARKET_DATA_URL`, `BCB_SGS_URL`, `TESOURO_PRICES_URL`) to empty in `.env`.

## 🧝 Frieren (Cmd+J)

`Cmd+J` (or `[FRIEREN // CMD+J]`) opens the companion popup. Its top is a stage where Frieren is an animated **mesh avatar** (made with [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio), played by `mesh-avatar-react`, WebGL2): she breathes, blinks, looks around and follows your pointer; looks at the input while you type; half-closes her eyes and looks up while Hermes thinks; moves her lips while the answer streams; smiles when a task gets done or an action succeeds; looks worried while an urgent nudge is open; is surprised when an approval arrives; and dozes off after five quiet minutes. With reduced motion she only breathes, blinks and changes expression. Without WebGL2 the pixel portrait stays. The avatar, its backdrop and how they were made are in `life-manager/packages/ui/src/assets/frieren-mesh/`.

## 🎮 Top-bar game & Config

The web header carries a small pixel-art idle game (`life-manager/apps/web/src/features/companion/game/`) in a lane above its orange shelf:
- **Battle**: every open task due or scheduled today, or overdue, becomes a monster. The task the focus timer is running on is the party's target (focus seconds are the damage), and completing a task kills its monster.
- **Town**: when no monster is left, Frieren wanders a street whose buildings unlock with a level derived from completed tasks and focus time (nothing extra is stored).
- The lane is 80 px tall; its expand toggle makes it about 150 px (the choice is kept in `localStorage`) and lets Frieren climb onto rooftops.

`/config` (`life-manager/apps/web/src/features/config/`) has four tabs: **GAME** manages the monster sprite sheets, **GUILD** the guild policy, **GALLERY** the character looks and credits (see above), and **UPLINK** holds the login, access-token and phone-pairing settings. A sheet is a PNG of 32×32 frames in three rows (idle, hurt, death), stored in Postgres (`game_assets`, migration `0006_game_assets.sql`, owned by the intelligence service) and served under `/api/game/assets`. Four built-in placeholder monsters are seeded at startup; they can be disabled or given new art, not deleted.

**`[✦ GENERATE WITH AI]`** makes a monster with Google's Gemini image model ("Nano Banana") in four steps you approve one by one: a reference image from your description (or your own upload), pixelation to 32×32 in the browser with the vendored [codixel](./life-manager/apps/web/src/features/config/codixel/) core (MIT), four poses of the same creature, then save. The server calls the model (`POST /api/game/generate`), so the key never reaches the browser. Set `NANOBANANA_API` in `.env` (optional: `NANOBANANA_MODEL`, `NANOBANANA_ENDPOINT`, `NANOBANANA_DAILY_LIMIT`; see `.env.example`) and recreate `hermes-intelligence` (or `hermes-server`). Without a key the generator answers 503 and the rest of the page keeps working.

---

## 🔒 Security Model

The system is meant for a home Wi-Fi network you control: devices on the LAN are trusted.

- **No login on the LAN.** The server asks for no login by default (`REQUIRE_WEB_LOGIN=false`),
  and the phone companion syncs over the LAN. Set `REQUIRE_WEB_LOGIN=true` to require the operator
  login and personal access tokens (`plm_pat_...`).
- **One port on the LAN.** In the split stack only `hermes-edge` listens on the network; the services,
  PostgreSQL and Redis listen on `127.0.0.1`. The edge answers `/internal/*` (service-to-service calls)
  and `/healthz` (container health checks) with 404.
- **Websites open in your browser are refused.** Every route (`/api/*`, `/mcp`, the SPA) checks, in
  every service (the edge passes these headers through):
  - **the `Host` header** (DNS rebinding): IP addresses, `localhost`, single-label names,
    `.local`/`.lan`/`.home`/`.internal`/`.home.arpa`/`.localhost` names, the host of
    `PUBLIC_BASE_URL` and the names in `ALLOWED_HOSTS` are answered; anything else gets a 403 that
    points to `ALLOWED_HOSTS`. Add the dotted names you reach the server by (a Tailscale `*.ts.net`
    name, a DynDNS name) there; `.example.com` also allows its subdomains.
  - **cross-site requests** (`Sec-Fetch-Site` / `Origin`): same-origin requests, allowlisted origins
    and native clients that send no `Origin` (the phone app, curl, Hermes on `/mcp`) pass; requests
    from other sites get a 403. Plain links and bookmarks to the server still open.
  - **CORS**: only the companion's origins (`capacitor://localhost`, `http(s)://localhost`, and its
    dev/preview servers on `http://localhost` and `http://127.0.0.1` ports `5174` and `4174`) plus
    `CORS_ALLOWED_ORIGINS`. To open the companion dev server from another device, add its origin
    (e.g. `http://192.168.1.10:5174`) to `CORS_ALLOWED_ORIGINS`.
- **AI write approvals.** `/mcp` tools run under three tiers (`READ`, `IMMEDIATE_UNDO`,
  `REQUIRE_APPROVAL`). A caller's `tools_policy` can only make a tier stricter, never looser. Knights
  set to `AUTO` still need approval for finance writes and for creating or configuring `command`/`sql`
  widgets. The intelligence service applies the tiers, then hands the tool to the service that owns
  its domain. Hermes' calls with the shared token (`PLM_MCP_TOKEN`) follow the guild policy; a
  champion's own token follows that knight's tool policy. Champion profiles hold their keys in a
  `.env` that the Dropbox sync never uploads.
- **Each service writes only its own tables.** All services share one PostgreSQL database, but each
  runs as its own role (`svc_<name>`, migration `0005_service_roles.sql`) that may write only the
  tables it owns; other domains' data is changed through the owning service. Services call each other
  on `/internal/*` with a service token (`plm_svc_...`, from `HERMES_INTERNAL_TOKEN` or generated into
  the database), which is the only credential those endpoints accept.
- **Known limits.** The tiers only bind an agent that is confined to MCP. Hermes runs on the host
  network with a terminal and the REST API needs no login on the LAN, so a prompt-injected Hermes
  could call the REST API directly (approve pending actions, add command widgets). It also receives
  the whole `.env`, database password included, so the database roles don't confine it either. Token
  scopes are stored but not enforced.

`podman-compose.yml` passes `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, `PUBLIC_BASE_URL` and
`REQUIRE_WEB_LOGIN` from `.env` to every server container; after changing them run
`./scripts/dev.sh release` (or `./scripts/dev.sh mono`), which recreates the containers whose
settings changed.

---

## 📖 Key Documentation
- [Authoritative v1.0 Specifications & Visual Atlas](./life-manager/systems-requirements/README.md)
- [Agent & Contributor Guide (`AGENTS.md`)](./AGENTS.md)
- [Claude Operational Summary (`CLAUDE.md`)](./CLAUDE.md)
- [System Architecture Overview](./documentation/architecture.md)
- [Second Brain CODE Methodology](./documentation/methodology.md)
