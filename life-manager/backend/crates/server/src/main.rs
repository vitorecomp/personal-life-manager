//! `HERMES // OS` server binary.
//!
//! ```text
//! server                    all-in-one monolith: every route, /mcp, the SPA, every background job
//!                           (PORT, default 8080; what the e2e harness, dev mode and the rollback run)
//! server serve <service>    one service of the split stack (HERMES_SERVICE_PORT, default
//!                           ${PORT_PREFIX}81NN; see `topology`), behind the edge proxy
//! server migrate            apply pending migrations and exit
//! server caddy-routes       print the edge proxy's Caddyfile (infra-deploy/Caddyfile)
//! ```
//!
//! A service runs as its own database role (`DB_ROLE`, default `svc_<name>`; `none` opts out).
//! With a role, only the platform migrates (on a separate unrestricted connection); the other
//! services wait until the schema reaches this build's newest migration.

use std::{net::SocketAddr, time::Duration};

use hermes_kit::{EventBusMode, db_role::DbRoleSetting, shutdown};
use hermes_server::{
    AppState, RunMode, ServerConfig, Service, build_router, build_service_router, topology,
};
use tracing_subscriber::{EnvFilter, layer::SubscriberExt, util::SubscriberInitExt};

const USAGE: &str = "usage: server [serve <service> | migrate | caddy-routes | help]
  (no arguments)     run every domain in one process (the monolith)
  serve <service>    run one service: platform, sync, todos, routines, goals, courses, finance,
                     dashboards, servers, intelligence
  migrate            apply pending database migrations and exit
  caddy-routes       print the edge proxy's Caddyfile";

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();

    match args.as_slice() {
        [] => {
            init_runtime_env();
            run_monolith().await
        }
        ["serve", name] => {
            let Some(service) = Service::parse(name) else {
                eprintln!("unknown service `{name}`\n\n{USAGE}");
                std::process::exit(2);
            };
            init_runtime_env();
            run_service(service).await
        }
        ["migrate"] => {
            init_runtime_env();
            let config = ServerConfig::from_env();
            hermes_kit::migrate::run_migrations_unrestricted(&config.database_url).await?;
            tracing::info!(
                "migrations applied (schema version {})",
                hermes_kit::migrate::latest_version()
            );
            Ok(())
        }
        ["caddy-routes"] => {
            print!("{}", topology::caddyfile());
            Ok(())
        }
        ["help"] | ["-h"] | ["--help"] => {
            println!("{USAGE}");
            Ok(())
        }
        _ => {
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    }
}

fn init_runtime_env() {
    let _ = dotenvy::dotenv();
    if let Err(e) = DbRoleSetting::from_env() {
        eprintln!("{e}");
        std::process::exit(2);
    }

    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,hermes_server=info,sqlx=warn")),
        )
        .with(tracing_subscriber::fmt::layer())
        .try_init()
        .ok();
}

async fn run_monolith() -> anyhow::Result<()> {
    let config = ServerConfig::from_env();
    let bind_addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;

    let state = AppState::connect(config, RunMode::Monolith).await?;
    state.initialize_database_and_background_tasks().await?;

    let shutdown = state.shutdown.clone();
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    tracing::info!("Personal Life Manager unified server listening on http://{bind_addr}");

    shutdown::serve(listener, app, shutdown, shutdown::DEFAULT_GRACE).await?;
    Ok(())
}

async fn run_service(service: Service) -> anyhow::Result<()> {
    let mut config = ServerConfig::from_env();
    // Services sit behind the edge proxy: loopback unless HERMES_SERVER_HOST / HOST says otherwise.
    config.host = hermes_kit::config::env_trimmed("HERMES_SERVER_HOST")
        .or_else(|| hermes_kit::config::env_trimmed("HOST"))
        .unwrap_or_else(|| "127.0.0.1".to_string());
    config.port = service.listen_port();
    if config.event_bus == Some(EventBusMode::Local) {
        tracing::warn!(
            "EVENT_BUS=local: {service} keeps its events to itself (the SSE stream and knight \
             triggers won't see them unless they run in this process)"
        );
    }
    let bind_addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;

    let mode = RunMode::Service(service);
    if config.event_bus.unwrap_or_else(|| mode.default_event_bus()) == EventBusMode::Redis {
        require_redis(config.redis_url.as_deref()).await?;
    }
    prepare_schema(service, &config, mode).await?;
    let state = AppState::connect(config, mode).await?;
    state.start_background(mode.roles()).await?;

    let shutdown = state.shutdown.clone();
    let app = build_service_router(service, state);

    let listener = tokio::net::TcpListener::bind(bind_addr).await?;
    tracing::info!("Personal Life Manager {service} service listening on http://{bind_addr}");

    shutdown::serve(listener, app, shutdown, shutdown::DEFAULT_GRACE).await?;
    Ok(())
}

/// Migrations before a service starts. Without a database role every service migrates (sqlx's
/// advisory lock serializes them). With roles on, only the platform migrates, on a separate
/// connection with the connecting user's rights; the others wait for the schema this build expects,
/// then check that their role exists.
async fn prepare_schema(
    service: Service,
    config: &ServerConfig,
    mode: RunMode,
) -> anyhow::Result<()> {
    let role = mode.db_role(&config.db_role);
    match &role {
        None => hermes_kit::migrate::run_migrations_unrestricted(&config.database_url).await?,
        Some(_) if service == Service::Platform => {
            hermes_kit::migrate::run_migrations_unrestricted(&config.database_url).await?
        }
        Some(_) => {
            let version =
                hermes_kit::migrate::wait_for_schema(&config.database_url, SCHEMA_WAIT).await?;
            tracing::info!("database schema at migration {version}");
        }
    }
    if let Some(role) = &role {
        hermes_kit::db_role::ensure_role_usable(&config.database_url, role).await?;
    }
    Ok(())
}

/// How long a service waits for the platform to apply the migrations.
const SCHEMA_WAIT: Duration = Duration::from_secs(180);

/// A service process shares its events over Redis: refuse to start without it (`EVENT_BUS=local`
/// opts out), so the container restarts instead of running with a silent event bus. Once running,
/// the bus reconnects by itself.
async fn require_redis(redis_url: Option<&str>) -> anyhow::Result<()> {
    let url = redis_url.unwrap_or_default();
    let client = redis::Client::open(url).map_err(|e| {
        anyhow::anyhow!("EVENT_BUS=redis needs a valid REDIS_URL ({e}); set EVENT_BUS=local to run without Redis")
    })?;
    let mut last_error = String::new();
    for attempt in 1..=10u32 {
        match tokio::time::timeout(
            Duration::from_secs(2),
            client.get_multiplexed_async_connection(),
        )
        .await
        {
            Ok(Ok(mut conn)) => {
                let pong: redis::RedisResult<String> =
                    redis::cmd("PING").query_async(&mut conn).await;
                match pong {
                    Ok(_) => return Ok(()),
                    Err(e) => last_error = e.to_string(),
                }
            }
            Ok(Err(e)) => last_error = e.to_string(),
            Err(_) => last_error = "connection timed out".to_string(),
        }
        tracing::warn!("waiting for Redis at {url} (attempt {attempt}/10): {last_error}");
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    anyhow::bail!(
        "Redis at {url} is unreachable ({last_error}); the split services share events over it \
         (EVENT_BUS=redis). Start Redis, or set EVENT_BUS=local to run without it."
    )
}
