# Personal Life Manager — Second Brain Documentation

Welcome to the documentation hub for **Personal Life Manager**. Internal identifiers (`hermes-*` crates and containers, `@hermes/*` packages) keep the `hermes` prefix of its former name `HERMES // OS`; *Hermes* alone is the AI agent.

---

## 📚 Table of Contents

- [System Architecture](./architecture.md) — High-level component topology (edge, per-domain services, Redis event bus, shared PostgreSQL with per-service roles), data flows, and runtime boundaries.
- [Second Brain Methodology](./methodology.md) — Operating principles: Capture, Organize, Distill, Express (CODE) across Personal Life Manager.
- [Authoritative v1.0 Specifications & Reference Atlas](../life-manager/systems-requirements/README.md) — Complete functional, API, database, and `REF-01`–`REF-14` Tactical FUI specifications.

---

## 🧭 Repository Map

| Directory | Role | Description |
| :--- | :--- | :--- |
| [`life-manager/backend/`](../AGENTS.md) | **Core Engine & API** | Multi-crate Rust 2024 workspace (`domain`, `kit`, `life-ops`, `intelligence`, `server`) serving REST, SSE, `/mcp`, and static SPA assets. One `server` binary, run as 10 per-domain services behind the Caddy edge (`hermes-edge`) or as one monolith. |
| [`life-manager/packages/`](../AGENTS.md) | **Shared UI & SDK** | `@hermes/ui` (`REF-02` `0px` Tactical FUI design system & pixel-art sprites) and `@hermes/api-client` (OpenAPI 3.1 SDK). |
| [`life-manager/apps/web/`](../life-manager/systems-requirements/README.md) | **Command Deck SPA** | 100% client-rendered Vite + React 19 Web SPA for Modules `03`–`11`, `/config` and the top-bar idle game. |
| [`life-manager/apps/mobile/`](../life-manager/systems-requirements/02-companion-app.md) | **Mobile Companion** | Offline-first Capacitor + SQLite mobile app scoped strictly to `ROUTINES`, `TODOS`, `COMPANION`, and `UPLINK_CONFIG`. |
| [`crawlers/`](../crawlers/README.md) | **Capture** | Python YouTube playlist/AI note collectors (`youtube-lists`, `youtube-ai`, `youtube-clean`), run by hand, and a template for future web/RSS crawlers. |
| [`scripts/`](../scripts/README.md) | **Sync & Hygiene** | Obsidian Second Brain vault clone/pull (`download_brain.sh`), Dropbox rclone sync (`sync_dropbox.sh`), dev mode and layout switching (`dev.sh`), SilverBullet libraries (`silverbullet-libs.sh`), and git hooks. |
| [`sub-systems/`](../sub-systems/README.md) | **Standalone Tools** | Independent automation sub-systems and calculators (`auto-players`, `satisfatory-plan`). |
| [`life-manager/infra-deploy/`](../life-manager/infra-deploy/README.md) | **Deploy & Run** | Server images built by podman (release `Dockerfile`, dev `Dockerfile.dev`), the edge's generated `Caddyfile` and the `pgvector` initialization script. The services are defined in the root [`podman-compose.yml`](../podman-compose.yml) (split stack), [`podman-compose.mono.yml`](../podman-compose.mono.yml) (monolith rollback) and [`podman-compose.dev.yml`](../podman-compose.dev.yml) (dev mode). |
| [`life-manager/systems-requirements/`](../life-manager/systems-requirements/README.md) | **Specifications** | Locked v1.0 specifications (`01`–`12`) and visual reference assets (`REF-01`–`REF-14`). |
| `data/` *(gitignored)* | **Private Vault** | Zero-tracked local directory holding `second-brain/`, `knowledge-data/`, and `database/`. |
| `hermes` / `silverbullet` services ([`podman-compose.yml`](../podman-compose.yml)) | **Agent & Vault Editor** | Hermes Agent container (the `hermes gateway` on `:8642`) over the vault in `data/second-brain/`, and the SilverBullet web editor over the same vault (`127.0.0.1:3010`). |
