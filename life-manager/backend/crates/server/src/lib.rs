//! `hermes-server` — Axum HTTP/SSE, `/mcp`, OpenAPI 3.1 and the CSR SPA fallback, run either as
//! the all-in-one monolith or as one per-domain service process.
//!
//! Exposes:
//! - `openapi::ApiDoc` (`GET /api/openapi.json`)
//! - `ServerConfig` (`from_env()`, `from_test_db(...)`)
//! - `AppState` (`new(...)`, `from_test_db(...)`, `with_static_dir(...)`, `connect(...)`,
//!   `migrate()`, `start_background(...)`)
//! - `build_router(state) -> Router` (monolith: every route) / `build_app`
//! - `build_service_router(service, state) -> Router` (one service's routes + `/healthz`)
//! - `routes::*` (each service's routes and handlers), `topology` (owners, ports, edge routing)
//! - Auth & SHA-256 PAT middleware, request guards, JSON errors: `hermes_kit`

pub mod openapi;
pub mod routes;
pub mod topology;

use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use axum::{
    Router,
    extract::{Request, State},
    http::{Method, StatusCode, header},
    middleware,
    response::{Html, IntoResponse, Response},
};
use hermes_domain::*;
use hermes_intelligence::{IntelligenceService, mcp::mcp_router};
use hermes_kit::{
    EventBus, EventBusMode, InternalBus, ServiceClient, ServiceToken, Shutdown,
    auth::{AuthState, auth_middleware},
    db_role::DbRoleSetting,
    error::api_not_found,
};
use hermes_life_ops::{LifeOpsConfig, LifeOpsService, ports::Remotes, workers};
use notify::RecommendedWatcher;
use sqlx::PgPool;
use tokio_cron_scheduler::JobScheduler;
use tower::ServiceExt;
use tower_http::services::ServeDir;

pub use hermes_kit::error::{
    ServerError, ServerResult, normalize_json_payload, parse_json_bytes, parse_optional_json_bytes,
};
pub use hermes_kit::request_guard;
pub use openapi::ApiDoc;
pub use topology::{Role, Service, ServiceTopology};

// =============================================================================
// 1. ServerConfig & AppState
// =============================================================================

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub redis_url: Option<String>,
    pub hermes_gateway_url: String,
    pub hermes_gateway_api_key: Option<String>,
    pub static_dist_dir: PathBuf,
    pub server_prober_interval_secs: u64,
    pub life_ops_config: LifeOpsConfig,
    /// Extra `Host` names to answer to (`ALLOWED_HOSTS`), on top of IPs, localhost, single-label
    /// and local-suffix names and the `PUBLIC_BASE_URL` host. See [`request_guard`].
    pub allowed_hosts: Vec<String>,
    /// Extra browser origins allowed cross-origin (`CORS_ALLOWED_ORIGINS`), on top of the mobile
    /// companion's. See [`request_guard`].
    pub cors_allowed_origins: Vec<String>,
    /// `EVENT_BUS` when set (`local` / `redis`); otherwise the mode's default applies (the
    /// monolith stays in-process, a service process bridges over Redis).
    pub event_bus: Option<EventBusMode>,
    /// `DB_MAX_CONNECTIONS` when set; otherwise 16 for the monolith or the service's default.
    pub db_max_connections: Option<u32>,
    /// `DB_ROLE`: the database role the pool `SET ROLE`s to (a service defaults to its own
    /// `svc_<name>`, the monolith to none). See `hermes_kit::db_role`.
    pub db_role: DbRoleSetting,
}

impl ServerConfig {
    pub fn from_env() -> Self {
        let host = std::env::var("HERMES_SERVER_HOST")
            .or_else(|_| std::env::var("HOST"))
            .unwrap_or_else(|_| "0.0.0.0".to_string());

        let port = std::env::var("PORT")
            .or_else(|_| std::env::var("HERMES_SERVER_PORT"))
            .ok()
            .and_then(|v| v.trim().parse::<u16>().ok())
            .unwrap_or(8080);

        let database_url = std::env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgres://hermes:hermes@127.0.0.1:5432/hermes_os".to_string());

        let redis_url = std::env::var("REDIS_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| Some("redis://127.0.0.1:6379".to_string()));

        let hermes_gateway_url = std::env::var("HERMES_GATEWAY_URL")
            .unwrap_or_else(|_| "http://127.0.0.1:8642/v1".to_string());

        let hermes_gateway_api_key = std::env::var("HERMES_GATEWAY_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let static_dist_dir = hermes_life_ops::config::path_from_env("STATIC_DIST_DIR")
            .unwrap_or_else(resolve_default_static_dist_dir);

        let server_prober_interval_secs = std::env::var("SERVER_PROBER_INTERVAL_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(60)
            .max(5);

        let life_ops_config = LifeOpsConfig::from_env();

        let allowed_hosts = std::env::var("ALLOWED_HOSTS")
            .map(|v| request_guard::parse_env_list(&v))
            .unwrap_or_default();
        let cors_allowed_origins = std::env::var("CORS_ALLOWED_ORIGINS")
            .map(|v| request_guard::parse_env_list(&v))
            .unwrap_or_default();

        let event_bus = hermes_kit::config::env_trimmed("EVENT_BUS")
            .and_then(|v| EventBusMode::parse(&v));
        let db_max_connections = hermes_kit::config::db_max_connections_from_env();
        // An invalid value is reported (and refused) by `server` at startup.
        let db_role = DbRoleSetting::from_env().unwrap_or(DbRoleSetting::Default);

        Self {
            host,
            port,
            database_url,
            redis_url,
            hermes_gateway_url,
            hermes_gateway_api_key,
            static_dist_dir,
            server_prober_interval_secs,
            life_ops_config,
            allowed_hosts,
            cors_allowed_origins,
            event_bus,
            db_max_connections,
            db_role,
        }
    }

    pub fn from_test_db(
        test_db: &hermes_life_ops::test_support::TestDb,
        static_dist_dir: Option<PathBuf>,
    ) -> Self {
        let life_ops_config = LifeOpsConfig {
            second_brain_dir: test_db.second_brain_dir.clone(),
            youtube_lists_db: test_db.youtube_lists_db.clone(),
            youtube_lists_notes_dir: test_db.youtube_lists_notes_dir.clone(),
            // Tests never reach a real market-data provider (a test sets a local mock's URL).
            market_data_url: None,
            bcb_sgs_url: None,
            tesouro_prices_url: None,
            ..LifeOpsConfig::default()
        };

        Self {
            host: "127.0.0.1".to_string(),
            port: 0,
            database_url: String::new(),
            redis_url: None,
            hermes_gateway_url: "http://127.0.0.1:59999/v1".to_string(),
            hermes_gateway_api_key: None,
            static_dist_dir: static_dist_dir
                .unwrap_or_else(|| test_db.temp_dir.join("web-dist")),
            server_prober_interval_secs: 3600,
            life_ops_config,
            allowed_hosts: Vec::new(),
            cors_allowed_origins: Vec::new(),
            event_bus: Some(EventBusMode::Local),
            db_max_connections: None,
            db_role: DbRoleSetting::Disabled,
        }
    }

    /// The Host / cross-site / CORS policy of [`request_guard`].
    pub fn request_guard_policy(&self) -> request_guard::RequestGuardPolicy {
        request_guard::RequestGuardPolicy::new(
            &self.allowed_hosts,
            &self.life_ops_config.public_base_url,
            &self.cors_allowed_origins,
        )
    }
}

fn resolve_default_static_dist_dir() -> PathBuf {
    let candidates = [
        PathBuf::from("apps/web/dist"),
        PathBuf::from("life-manager/apps/web/dist"),
        PathBuf::from("../apps/web/dist"),
        PathBuf::from("../../apps/web/dist"),
        PathBuf::from("/app/apps/web/dist"),
    ];
    for candidate in &candidates {
        if candidate.exists() {
            return candidate.clone();
        }
    }
    PathBuf::from("apps/web/dist")
}

/// What a process runs: every domain (no arguments) or one service (`server serve <name>`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunMode {
    Monolith,
    Service(Service),
}

impl RunMode {
    /// Background jobs this process owns.
    pub fn roles(self) -> &'static [Role] {
        match self {
            RunMode::Monolith => &Role::ALL,
            RunMode::Service(svc) => svc.roles(),
        }
    }

    /// Pool size unless `DB_MAX_CONNECTIONS` says otherwise.
    pub fn default_db_max_connections(self) -> u32 {
        match self {
            RunMode::Monolith => 16,
            RunMode::Service(svc) => svc.default_db_max_connections(),
        }
    }

    /// The database role this mode runs as, given `DB_ROLE`: a service defaults to its own
    /// `svc_<name>`, the monolith keeps the connecting user's rights.
    pub fn db_role(self, setting: &DbRoleSetting) -> Option<String> {
        match self {
            RunMode::Monolith => setting.resolve(None),
            RunMode::Service(svc) => setting.resolve(Some(svc.db_role())),
        }
    }

    /// `EVENT_BUS` unless set: in-process for the monolith, Redis for a service.
    pub fn default_event_bus(self) -> EventBusMode {
        match self {
            RunMode::Monolith => EventBusMode::Local,
            RunMode::Service(_) => EventBusMode::Redis,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            RunMode::Monolith => "monolith",
            RunMode::Service(svc) => svc.name(),
        }
    }
}

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<ServerConfig>,
    pub life_ops: LifeOpsService,
    pub intelligence: IntelligenceService,
    pub knight_scheduler: Arc<tokio::sync::Mutex<Option<JobScheduler>>>,
    pub vault_watcher: Arc<tokio::sync::Mutex<Option<RecommendedWatcher>>>,
    pub mode: RunMode,
    /// Triggered on SIGTERM / Ctrl+C; long-lived streams end when it fires.
    pub shutdown: Shutdown,
    /// The service token: accepted on `/api/*` and required on `/internal/*`; sent to the other
    /// services by `life_ops.remotes`.
    pub service_token: ServiceToken,
    /// The database role the pool runs as (`None`: the connecting user's full rights).
    pub db_role: Option<String>,
}

impl AppState {
    pub fn new(
        config: ServerConfig,
        life_ops: LifeOpsService,
        intelligence: IntelligenceService,
    ) -> Self {
        let service_token = ServiceToken::from_database(life_ops.pool.clone());
        Self {
            config: Arc::new(config),
            life_ops,
            intelligence,
            knight_scheduler: Arc::new(tokio::sync::Mutex::new(None)),
            vault_watcher: Arc::new(tokio::sync::Mutex::new(None)),
            mode: RunMode::Monolith,
            shutdown: Shutdown::new(),
            service_token,
            db_role: None,
        }
    }

    /// Uses `token` as the service token (instead of the database's).
    pub fn with_service_token(mut self, token: ServiceToken) -> Self {
        self.service_token = token;
        self
    }

    pub fn from_test_db(test_db: &hermes_life_ops::test_support::TestDb) -> Self {
        let config = ServerConfig::from_test_db(test_db, None);
        let life_ops = LifeOpsService::from_test_db(test_db);
        // Champions go to the test's temporary folder, never to `data/`.
        let intelligence = IntelligenceService::new(
            life_ops.clone(),
            Some(config.hermes_gateway_url.clone()),
            config.hermes_gateway_api_key.clone(),
        )
        .with_champion_config(IntelligenceService::test_champion_config(test_db));
        Self::new(config, life_ops, intelligence)
    }

    pub fn with_static_dir(mut self, static_dist_dir: PathBuf) -> Self {
        let mut cfg = (*self.config).clone();
        cfg.static_dist_dir = static_dist_dir;
        self.config = Arc::new(cfg);
        self
    }

    pub fn with_gateway_url(mut self, gateway_url: impl Into<String>) -> Self {
        let gw = gateway_url.into();
        let mut cfg = (*self.config).clone();
        cfg.hermes_gateway_url = gw.clone();
        self.config = Arc::new(cfg);
        let champions = self.intelligence.champions.clone();
        self.intelligence = IntelligenceService::new(
            self.life_ops.clone(),
            Some(gw),
            self.config.hermes_gateway_api_key.clone(),
        );
        self.intelligence.champions = champions;
        self
    }

    /// Uses `config` for champions (tests: a temporary profiles folder, a known shared MCP token).
    pub fn with_champion_config(mut self, config: hermes_intelligence::ChampionConfig) -> Self {
        self.intelligence = self.intelligence.with_champion_config(config);
        self
    }

    /// Marks this state as belonging to `mode` (routing of `/api/health/services`, roles).
    pub fn with_mode(mut self, mode: RunMode) -> Self {
        self.mode = mode;
        self
    }

    /// The monolith's state (in-process event bus unless `EVENT_BUS=redis`).
    pub async fn connect_from_config(config: ServerConfig) -> anyhow::Result<Self> {
        Self::connect(config, RunMode::Monolith).await
    }

    /// Connects the pool (`DB_MAX_CONNECTIONS` or the mode's default), Redis and the event bus.
    /// A Redis-bridged bus subscribes to other processes' events only when this process has a
    /// role that consumes them (SSE fan-in, knight triggers).
    pub async fn connect(config: ServerConfig, mode: RunMode) -> anyhow::Result<Self> {
        let max_connections = config
            .db_max_connections
            .unwrap_or_else(|| mode.default_db_max_connections());
        let db_role = mode.db_role(&config.db_role);
        let pool = hermes_kit::config::connect_pool_as(
            &config.database_url,
            max_connections,
            db_role.as_deref(),
        )
        .await?;
        let current_user: String = sqlx::query_scalar("SELECT current_user::text")
            .fetch_one(&pool)
            .await?;
        tracing::info!(
            "database: connected as `{current_user}` ({})",
            if db_role.is_some() {
                "per-service role: writes limited to the tables this service owns"
            } else {
                "full rights"
            }
        );
        let service_token = ServiceToken::from_env_or_database(pool.clone())
            .map_err(|e| anyhow::anyhow!(e))?;

        let redis_client = config
            .redis_url
            .as_deref()
            .and_then(|url| redis::Client::open(url).ok());

        let bus_mode = config.event_bus.unwrap_or_else(|| mode.default_event_bus());
        let database_name = hermes_kit::config::database_name(&config.database_url);
        let events = match bus_mode {
            EventBusMode::Local => EventBus::local(),
            EventBusMode::Redis => {
                let Some(client) = redis_client.clone() else {
                    anyhow::bail!(
                        "EVENT_BUS=redis needs a valid REDIS_URL (got {:?}); set EVENT_BUS=local to run without Redis",
                        config.redis_url
                    );
                };
                let channel = hermes_kit::events::system_events_channel(&database_name);
                let subscribe = mode.roles().iter().any(|r| r.needs_remote_events());
                tracing::info!(
                    "event bus: Redis channel {channel} ({})",
                    if subscribe { "publish + subscribe" } else { "publish" }
                );
                EventBus::redis(client, channel, subscribe)
            }
        };

        // Service-to-service events: separate channel, subscribed only by the derived-data workers.
        let internal = match (bus_mode, redis_client.clone()) {
            (EventBusMode::Redis, Some(client)) => {
                let channel = hermes_kit::events::internal_events_channel(&database_name);
                let subscribe = mode.roles().iter().any(|r| r.needs_internal_events());
                InternalBus::redis(client, channel, subscribe)
            }
            _ => InternalBus::local(),
        };

        // A service reaches every other domain over HTTP; the monolith runs them all in-process.
        let remotes = match mode {
            RunMode::Monolith => Remotes::default(),
            RunMode::Service(svc) => Remotes::for_service(
                svc,
                service_token.clone(),
                hermes_kit::internal::default_http_client(),
            ),
        };

        let life_ops = LifeOpsService::new(pool, redis_client, config.life_ops_config.clone())
            .with_event_bus(events)
            .with_internal_bus(internal)
            .with_remotes(remotes);
        let intelligence = IntelligenceService::new(
            life_ops.clone(),
            Some(config.hermes_gateway_url.clone()),
            config.hermes_gateway_api_key.clone(),
        );

        let mut state = Self::new(config, life_ops, intelligence)
            .with_mode(mode)
            .with_service_token(service_token);
        state.db_role = db_role;
        Ok(state)
    }

    /// Applies pending migrations (see `hermes_kit::migrate`). A pool restricted to a service role
    /// can't run DDL, so then a separate connection with the connecting user's rights migrates.
    pub async fn migrate(&self) -> anyhow::Result<()> {
        if self.db_role.is_some() && !self.config.database_url.is_empty() {
            hermes_kit::migrate::run_migrations_unrestricted(&self.config.database_url).await
        } else {
            hermes_kit::migrate::run_migrations(&self.life_ops.pool).await?;
            Ok(())
        }
    }

    /// Starts the background jobs of `roles` (see [`Role`]).
    pub async fn start_background(&self, roles: &[Role]) -> anyhow::Result<()> {
        if roles.contains(&Role::AdminBootstrap) {
            let _ = self.life_ops.ensure_admin_user().await?;
            let _ = self.life_ops.ensure_bootstrap_pat().await?;
            // The four starter decks are seeded with `in_rotation = TRUE` by migration 0003, once.
            // Rotation is the operator's choice from then on, so startup must not reset it.
        }

        if roles.contains(&Role::ServerProber) {
            // Background Server Prober loop
            let prober_svc = self.life_ops.clone();
            let prober_interval = self.config.server_prober_interval_secs;
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(prober_interval));
                // Skip immediate tick at t=0 so startup is instantaneous
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    let _ = prober_svc.check_all_servers().await;
                }
            });
        }

        if roles.contains(&Role::KnightScheduler) {
            // Background Knight Cron Scheduler & SystemEvent listener
            if let Ok(sched) = self.intelligence.spawn_knight_scheduler().await {
                let mut guard = self.knight_scheduler.lock().await;
                *guard = Some(sched);
            }
        }

        if roles.contains(&Role::VaultWatcher) {
            // Background Second Brain Vault watcher
            if let Ok(watcher) = self.intelligence.spawn_vault_watcher() {
                let mut guard = self.vault_watcher.lock().await;
                *guard = Some(watcher);
            }
        }

        if roles.contains(&Role::GameAssetSeed) {
            // Decorative: a failure is logged, the service still starts (the web game falls back
            // to its bundled sheets).
            match self.intelligence.seed_builtin_game_assets().await {
                Ok(0) => {}
                Ok(n) => tracing::info!("game assets: inserted {n} built-in monster(s)"),
                Err(e) => tracing::warn!("game assets: seeding the built-in monsters failed: {e}"),
            }
            match self.intelligence.seed_builtin_gallery_assets().await {
                Ok(0) => {}
                Ok(n) => tracing::info!("gallery: inserted {n} built-in placeholder look(s)"),
                Err(e) => tracing::warn!("gallery: seeding the placeholder looks failed: {e}"),
            }
            // The AI monster generator (`/api/game/generate`) lives next to the assets. Only the
            // endpoint's host is logged, never the key.
            let generator = self.intelligence.monster_gen.config();
            let hosts: Vec<String> = generator
                .endpoint_urls()
                .iter()
                .map(|url| {
                    reqwest::Url::parse(url)
                        .ok()
                        .and_then(|u| u.host_str().map(str::to_string))
                        .unwrap_or_else(|| "a custom endpoint".to_string())
                })
                .collect();
            if hosts.is_empty() {
                tracing::info!("game generator: off (NANOBANANA_API is unset)");
            } else {
                tracing::info!(
                    "game generator: {} via {} (up to {} generations a day)",
                    generator.model,
                    hosts.join(", then "),
                    generator.daily_limit
                );
            }
        }

        if roles.contains(&Role::GalleryWorker) {
            // The character gallery's jobs; a missing node only fails the jobs (logged here).
            match self.intelligence.pixelator.ping().await {
                Ok(version) => tracing::info!("gallery pixelator: node {version}"),
                Err(e) => tracing::warn!("gallery pixelator: {e}; gallery jobs will fail"),
            }
            self.intelligence.spawn_gallery_worker();
        }

        // Derived-data workers (each recomputes fully at startup, then on `InternalEvent`s).
        if roles.contains(&Role::GoalRollups) {
            workers::spawn_goal_rollup_worker(self.life_ops.clone());
        }
        if roles.contains(&Role::StudyTime) {
            workers::spawn_study_time_worker(self.life_ops.clone());
        }
        if roles.contains(&Role::CheckinExport) {
            workers::spawn_checkin_export_worker(self.life_ops.clone());
        }
        if roles.contains(&Role::MarketData) {
            hermes_life_ops::finance::spawn_market_data_worker(self.life_ops.clone());
        }

        Ok(())
    }

    /// The monolith's startup: migrations, then every background job.
    pub async fn initialize_database_and_background_tasks(&self) -> anyhow::Result<()> {
        self.migrate().await?;
        self.start_background(&Role::ALL).await
    }

    pub fn pool(&self) -> &PgPool {
        &self.life_ops.pool
    }

    fn auth_state(&self) -> AuthState {
        AuthState {
            pool: self.life_ops.pool.clone(),
            require_web_login: self.config.life_ops_config.require_web_login,
            service_token: Some(self.service_token.clone()),
        }
    }

    /// The port to the intelligence domain (Hermes sessions), for routes of other domains.
    pub fn intelligence_port(&self) -> IntelligencePort<'_> {
        match self.life_ops.remotes.get(Service::Intelligence) {
            Some(client) => IntelligencePort::Http(client),
            None => IntelligencePort::InProcess(&self.intelligence),
        }
    }
}

/// How another domain reaches the intelligence domain: in-process (monolith, or the intelligence
/// service itself) or over HTTP (its REST routes, with the service token). The intelligence code
/// lives above `hermes-life-ops`, so this port is defined here, next to the routes that use it.
#[derive(Clone, Copy)]
pub enum IntelligencePort<'a> {
    InProcess(&'a IntelligenceService),
    Http(&'a ServiceClient),
}

impl IntelligencePort<'_> {
    /// `POST /api/hermes/sessions`.
    pub async fn create_session(&self, req: CreateHermesSessionRequest) -> Result<(), ApiError> {
        match self {
            IntelligencePort::InProcess(intel) => intel.create_session(req).await.map(|_| ()),
            IntelligencePort::Http(client) => {
                let _: serde_json::Value = client.post("/api/hermes/sessions", &req).await?;
                Ok(())
            }
        }
    }
}

// =============================================================================
// 2. Router Construction (`build_router` / `build_service_router`)
// =============================================================================

pub fn build_app(state: AppState) -> Router {
    build_router(state)
}

/// The monolith: every service's routes, `/mcp`, and the SPA fallback.
pub fn build_router(state: AppState) -> Router {
    assemble(routes::all(), true, true, None, state)
}

/// One service process: its own routes (plus `/mcp` for intelligence), `GET /healthz`, and JSON
/// 404 for everything else; the platform also serves the SPA, as the edge's fallback upstream.
/// Same middleware order as the monolith.
pub fn build_service_router(service: Service, state: AppState) -> Router {
    assemble(
        routes::for_service(service),
        service == Service::Intelligence,
        service == Service::Platform,
        Some(service),
        state,
    )
}

fn assemble(
    routes: routes::Routes,
    with_mcp: bool,
    with_spa: bool,
    healthz_for: Option<Service>,
    state: AppState,
) -> Router {
    let auth = state.auth_state();

    let api_router = routes
        .into_router()
        // Catch-all for unknown `/api/*` routes so they NEVER fall through to SPA HTML
        .route("/api/{*rest}", axum::routing::any(api_not_found))
        .layer(middleware::from_fn_with_state(auth.clone(), auth_middleware))
        .with_state(state.clone());

    // Browser-facing guards (see `request_guard`): CORS only for the mobile companion's origins
    // (+ `CORS_ALLOWED_ORIGINS`), and, outermost, on every route including `/mcp` and the SPA:
    // the Host allowlist (DNS rebinding, `ALLOWED_HOSTS`) and cross-site request blocking.
    let guard_policy = Arc::new(state.config.request_guard_policy());
    let cors = guard_policy.cors_layer();

    let mut app_router = Router::new().merge(api_router);
    app_router = if with_spa {
        app_router.fallback(handle_spa_or_static_fallback)
    } else {
        app_router.fallback(api_not_found)
    };
    let mut app_router = app_router.with_state(state.clone());

    if with_mcp {
        let mcp_subrouter = mcp_router(Arc::new(state.intelligence.clone()))
            .layer(middleware::from_fn_with_state(auth, auth_middleware));
        app_router = app_router.merge(mcp_subrouter);
    }
    if let Some(service) = healthz_for {
        app_router =
            app_router.merge(hermes_kit::health::healthz_router(service.name(), SYSTEM_VERSION));
    }
    // Service-to-service endpoints (service token only; the edge never forwards them).
    app_router = app_router.merge(routes::internal::router(state.clone()));

    app_router
        .layer(cors)
        .layer(middleware::from_fn_with_state(
            guard_policy,
            request_guard::request_guard_middleware,
        ))
}

// =============================================================================
// 3. Static Bundle & CSR SPA Fallback (`STATIC_DIST_DIR` + Security Guards)
// =============================================================================

const FALLBACK_CSR_SHELL_HTML: &str = r#"<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Personal Life Manager</title>
  </head>
  <body style="background:#08080B;color:#F6F6F4;margin:0;border-radius:0;">
    <div id="root"></div>
    <script type="module" src="/assets/index.js"></script>
  </body>
</html>
"#;

async fn handle_spa_or_static_fallback(
    State(state): State<AppState>,
    req: Request,
) -> Response {
    let raw_uri = req.uri().to_string();
    let raw_lower = raw_uri.to_ascii_lowercase();
    let path = req.uri().path().to_string();

    // 1. Block path traversal probes (`/..`, `%2e%2e`, `%2f`, `\`) with 400 Bad Request
    if path.contains("..")
        || path.contains('\\')
        || raw_lower.contains("%2e")
        || raw_lower.contains("%2f")
        || raw_lower.contains("%5c")
    {
        return ServerError(ApiError::bad_request("Path traversal is forbidden")).into_response();
    }

    // 2. Never serve HTML for `/api` or `/mcp` prefixes
    if path == "/api" || path.starts_with("/api/") || path == "/mcp" || path.starts_with("/mcp/") {
        return ServerError(ApiError::not_found(format!(
            "Endpoint '{}' not found",
            path
        )))
        .into_response();
    }

    let method = req.method().clone();
    let dist_dir: &Path = &state.config.static_dist_dir;

    // 3. Try serving an exact static file from `STATIC_DIST_DIR` via `ServeDir`
    if dist_dir.exists() && path != "/" {
        let rel = path.trim_start_matches('/');
        let candidate = dist_dir.join(rel);
        if candidate.is_file() {
            let Ok(resp) = ServeDir::new(dist_dir).oneshot(req).await;
            if resp.status().is_success() || resp.status().is_redirection() {
                return resp.into_response();
            }
        }
    }

    // 4. If the path looks like a missing static asset or file probe (e.g. `/assets/nonexistent.js`,
    // `/package.json`, `/Cargo.toml`) rather than a client SPA route, return 404 Not Found!
    let last_segment = path.rsplit('/').next().unwrap_or("");
    let is_html_file = last_segment.ends_with(".html");
    if (path.starts_with("/assets/") || (last_segment.contains('.') && !is_html_file))
        && path != "/"
    {
        return ServerError(ApiError::not_found(format!(
            "Static asset '{}' not found",
            path
        )))
        .into_response();
    }

    // 5. Only serve SPA `index.html` for `GET` / `HEAD` navigation requests
    if method != Method::GET && method != Method::HEAD {
        return ServerError(ApiError::not_found(format!(
            "Route '{}' not found",
            path
        )))
        .into_response();
    }

    let index_path = dist_dir.join("index.html");
    let html = std::fs::read_to_string(&index_path)
        .unwrap_or_else(|_| FALLBACK_CSR_SHELL_HTML.to_string());

    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        Html(html),
    )
        .into_response()
}
