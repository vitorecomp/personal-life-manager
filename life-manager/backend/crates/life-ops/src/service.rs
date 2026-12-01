//! Core `LifeOpsService` handle combining `PgPool`, `redis::Client`, `LifeOpsConfig`,
//! the `SystemEvent` bus (`hermes_kit::EventBus`), the service-to-service `InternalEvent` bus,
//! the clients of the other services (`Remotes`, see `crate::ports`) and `reqwest::Client`.

use std::sync::Arc;
use std::time::Duration;

use hermes_domain::{error::ApiError, events::SystemEvent, internal::InternalEvent};
use hermes_kit::{EventBus, InternalBus};
use sqlx::PgPool;
use tokio::sync::broadcast;

use crate::{config::LifeOpsConfig, finance::MarketRuntime, ports::Remotes, test_support::TestDb};

#[derive(Clone)]
pub struct LifeOpsService {
    pub pool: PgPool,
    pub redis: Option<redis::Client>,
    pub config: LifeOpsConfig,
    /// In-process by default; `with_event_bus` swaps in a Redis-bridged bus (split services).
    pub events: EventBus,
    /// Service-to-service events (goal rollups, study time, check-in notes). In-process by default.
    pub internal: InternalBus,
    /// The other services this process calls over HTTP; a domain without a client here runs
    /// in-process (the monolith has none).
    pub remotes: Remotes,
    pub http_client: reqwest::Client,
    /// Market-data client state: request throttle and the refresh lock (`crate::finance::refresh`).
    pub market: Arc<MarketRuntime>,
}

impl LifeOpsService {
    pub fn new(pool: PgPool, redis: Option<redis::Client>, config: LifeOpsConfig) -> Self {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            pool,
            redis,
            config,
            events: EventBus::local(),
            internal: InternalBus::local(),
            remotes: Remotes::default(),
            http_client,
            market: MarketRuntime::shared(),
        }
    }

    /// Uses `market` (tests: fast retries against a local mock server).
    pub fn with_market_runtime(mut self, market: Arc<MarketRuntime>) -> Self {
        self.market = market;
        self
    }

    /// Uses `internal` instead of the in-process internal bus created by `new`.
    pub fn with_internal_bus(mut self, internal: InternalBus) -> Self {
        self.internal = internal;
        self
    }

    /// Calls the services in `remotes` over HTTP instead of in-process.
    pub fn with_remotes(mut self, remotes: Remotes) -> Self {
        self.remotes = remotes;
        self
    }

    /// Publishes a service-to-service event (no-op for `None`).
    pub fn emit_internal(&self, event: Option<InternalEvent>) {
        if let Some(event) = event {
            self.internal.emit(event);
        }
    }

    /// Uses `events` instead of the in-process bus created by `new`.
    pub fn with_event_bus(mut self, events: EventBus) -> Self {
        self.events = events;
        self
    }

    pub fn from_test_db(test_db: &TestDb) -> Self {
        let config = LifeOpsConfig::from_test_db(test_db);
        let redis = config
            .redis_url
            .as_deref()
            .and_then(|u| redis::Client::open(u).ok());
        Self::new(test_db.pool.clone(), redis, config)
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<SystemEvent> {
        self.events.subscribe()
    }

    pub fn emit_event(&self, event: SystemEvent) {
        self.events.emit(event);
    }

    pub async fn latest_server_seq(&self) -> Result<i64, ApiError> {
        hermes_kit::auth::latest_server_seq(&self.pool).await
    }
}
