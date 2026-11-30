//! Unified `IntelligenceService` facade combining `LifeOpsService`, `PgPool`,
//! `hermes gateway` configuration, `second_brain_dir`, and the `SystemEvent` bus (shared with
//! `LifeOpsService`).

use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

use hermes_domain::events::SystemEvent;
use hermes_kit::EventBus;
use hermes_life_ops::{LifeOpsService, test_support::TestDb};
use sqlx::PgPool;
use tokio::sync::{Mutex, RwLock, broadcast};
use tokio_cron_scheduler::JobScheduler;
use uuid::Uuid;

use crate::{
    DEFAULT_HERMES_GATEWAY_URL,
    champions::ChampionConfig,
    gallery::GalleryTuning,
    game_ai::{MonsterGenConfig, MonsterGenerator},
    gateway_client::GatewayClient,
    pixelator::{Pixelator, PixelatorConfig},
};

/// Connect timeout for requests to the Hermes gateway.
pub const GATEWAY_CONNECT_TIMEOUT_SECS: u64 = 5;
/// Default overall timeout (connect + full reply) for chat and Knight-run gateway requests.
pub const DEFAULT_GATEWAY_REQUEST_TIMEOUT_SECS: u64 = 300;

/// Overall timeout for chat / Knight-run gateway requests: `HERMES_GATEWAY_TIMEOUT_SECS`
/// (seconds, minimum 1), else 300s.
pub fn gateway_request_timeout() -> Duration {
    let secs = std::env::var("HERMES_GATEWAY_TIMEOUT_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|n| *n > 0)
        .unwrap_or(DEFAULT_GATEWAY_REQUEST_TIMEOUT_SECS);
    Duration::from_secs(secs)
}

/// Gateway URL of test services: a closed local port (same as the server's test config).
pub const TEST_UNREACHABLE_GATEWAY_URL: &str = "http://127.0.0.1:59999/v1";

/// Timing of the quest dispatcher and the run followers (tests shorten them).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GuildTuning {
    /// How often the dispatcher looks at the board when nothing wakes it.
    pub dispatch_tick: Duration,
    /// First / longest wait before a quest the gateway refused (busy, down) is tried again.
    pub quest_backoff_base: Duration,
    pub quest_backoff_max: Duration,
    /// First / longest wait before a follower reconnects to a run's event stream.
    pub follower_retry_base: Duration,
    pub follower_retry_max: Duration,
    /// How long a dispatcher may hold a quest while asking the gateway.
    pub claim_ttl: Duration,
}

impl Default for GuildTuning {
    fn default() -> Self {
        Self {
            dispatch_tick: Duration::from_secs(5),
            quest_backoff_base: Duration::from_secs(5),
            quest_backoff_max: Duration::from_secs(300),
            follower_retry_base: Duration::from_secs(1),
            follower_retry_max: Duration::from_secs(30),
            claim_ttl: Duration::from_secs(60),
        }
    }
}

/// `HERMES_GATEWAY_MAX_RUNS`: the gateway's `max_concurrent_runs`, when the operator tells us
/// (the dispatcher then doesn't even ask past it; without it, 429s pace the queue).
pub fn gateway_max_runs_from_env() -> Option<i64> {
    std::env::var("HERMES_GATEWAY_MAX_RUNS")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|n| *n > 0)
}

#[derive(Clone)]
pub struct IntelligenceService {
    pub life_ops: LifeOpsService,
    pub pool: PgPool,
    pub gateway_url: String,
    pub gateway_api_key: Option<String>,
    pub second_brain_dir: PathBuf,
    pub events: EventBus,
    pub http_client: reqwest::Client,
    pub dismissed_nudges: Arc<RwLock<HashSet<Uuid>>>,
    pub knight_scheduler: Arc<Mutex<Option<JobScheduler>>>,
    /// The AI monster generator (`NANOBANANA_*`) and its per-process daily count.
    pub monster_gen: Arc<MonsterGenerator>,
    /// Typed client for the gateway's sessions and runs (`gateway_client`).
    pub gateway: GatewayClient,
    /// Knight runs this process follows (one follower task per run).
    pub run_followers: Arc<std::sync::Mutex<HashSet<Uuid>>>,
    /// Wakes the quest dispatcher (a quest was queued, a run ended).
    pub dispatch_notify: Arc<tokio::sync::Notify>,
    /// The gateway said it was full (429) until then.
    pub gateway_busy_until: Arc<std::sync::Mutex<Option<chrono::DateTime<chrono::Utc>>>>,
    /// `HERMES_GATEWAY_MAX_RUNS`.
    pub gateway_max_runs: Option<i64>,
    pub guild_tuning: GuildTuning,
    /// Cron trigger id -> its job in the knight scheduler (replaced on edit, removed on delete).
    pub cron_jobs: Arc<Mutex<HashMap<Uuid, Uuid>>>,
    /// Champion provisioning (`HERMES_PROFILES_DIR`, `PLM_MCP_TOKEN`, ...).
    pub champions: Arc<ChampionConfig>,
    /// Serializes promote / demote / delete of champions in this process.
    pub champion_lock: Arc<Mutex<()>>,
    /// Councils whose rounds this process is running.
    pub council_tasks: Arc<std::sync::Mutex<HashSet<Uuid>>>,
    /// The character gallery's pixelator (`node`, `HERMES_PIXELATOR_SCRIPT`).
    pub pixelator: Arc<Pixelator>,
    /// Wakes the gallery worker (a job was queued).
    pub gallery_notify: Arc<tokio::sync::Notify>,
    pub gallery_tuning: GalleryTuning,
}

impl IntelligenceService {
    pub fn new(
        life_ops: LifeOpsService,
        gateway_url: Option<String>,
        gateway_api_key: Option<String>,
    ) -> Self {
        let pool = life_ops.pool.clone();
        let second_brain_dir = life_ops.config.second_brain_dir.clone();
        let events = life_ops.events.clone();
        let resolved_gateway_url = gateway_url
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| {
                if life_ops.config.hermes_gateway_url.trim().is_empty() {
                    DEFAULT_HERMES_GATEWAY_URL.to_string()
                } else {
                    life_ops.config.hermes_gateway_url.clone()
                }
            });
        let resolved_api_key = gateway_api_key.or_else(|| {
            std::env::var("HERMES_API_KEY")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });
        // Used for real gateway work (chat completions, Knight runs): a Hermes turn with tool use
        // can take minutes and the reply is read whole, so only connecting is kept short. The
        // health probe builds its own sub-second client.
        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(GATEWAY_CONNECT_TIMEOUT_SECS))
            .timeout(gateway_request_timeout())
            .build()
            .unwrap_or_else(|_| life_ops.http_client.clone());

        let gateway = GatewayClient::new(&resolved_gateway_url, resolved_api_key.clone());

        Self {
            life_ops,
            pool,
            gateway_url: resolved_gateway_url,
            gateway_api_key: resolved_api_key,
            second_brain_dir,
            events,
            http_client,
            dismissed_nudges: Arc::new(RwLock::new(HashSet::new())),
            knight_scheduler: Arc::new(Mutex::new(None)),
            monster_gen: Arc::new(MonsterGenerator::from_env()),
            gateway,
            run_followers: Arc::new(std::sync::Mutex::new(HashSet::new())),
            dispatch_notify: Arc::new(tokio::sync::Notify::new()),
            gateway_busy_until: Arc::new(std::sync::Mutex::new(None)),
            gateway_max_runs: gateway_max_runs_from_env(),
            guild_tuning: GuildTuning::default(),
            cron_jobs: Arc::new(Mutex::new(HashMap::new())),
            champions: Arc::new(ChampionConfig::from_env()),
            champion_lock: Arc::new(Mutex::new(())),
            council_tasks: Arc::new(std::sync::Mutex::new(HashSet::new())),
            pixelator: Arc::new(Pixelator::from_env()),
            gallery_notify: Arc::new(tokio::sync::Notify::new()),
            gallery_tuning: GalleryTuning::default(),
        }
    }

    pub fn from_life_ops(life_ops: LifeOpsService) -> Self {
        Self::new(life_ops, None, None)
    }

    /// A service on a test database. Its gateway URL points at a closed local port, so a test
    /// never reaches a real gateway by accident (tests that need one start a mock and use
    /// [`Self::with_gateway_url`]).
    pub fn from_test_db(test_db: &TestDb) -> Self {
        let life_ops = LifeOpsService::from_test_db(test_db);
        Self::new(
            life_ops,
            Some(TEST_UNREACHABLE_GATEWAY_URL.to_string()),
            Some("test-gateway-key".to_string()),
        )
        .with_champion_config(Self::test_champion_config(test_db))
    }

    /// Champions of a test service: provisioned into the test's temporary folder, never into
    /// `data/` (whatever the environment says).
    pub fn test_champion_config(test_db: &TestDb) -> ChampionConfig {
        ChampionConfig::for_profiles_dir(test_db.temp_dir.join("hermes-profiles"))
    }

    /// Uses `config` for champions (tests: a temporary profiles folder, a known shared token).
    pub fn with_champion_config(mut self, config: ChampionConfig) -> Self {
        self.champions = Arc::new(config);
        self
    }

    pub fn with_gateway_url(mut self, gateway_url: impl Into<String>) -> Self {
        let url = gateway_url.into();
        self.life_ops.config.hermes_gateway_url = url.clone();
        self.gateway = GatewayClient::new(&url, self.gateway_api_key.clone());
        self.gateway_url = url;
        self
    }

    pub fn with_gateway_api_key(mut self, api_key: Option<String>) -> Self {
        self.gateway = GatewayClient::new(&self.gateway_url, api_key.clone());
        self.gateway_api_key = api_key;
        self
    }

    /// Uses `tuning` for the quest dispatcher and run followers (tests shorten the waits).
    pub fn with_guild_tuning(mut self, tuning: GuildTuning) -> Self {
        self.guild_tuning = tuning;
        self
    }

    /// Caps concurrent knight runs at `max` (`HERMES_GATEWAY_MAX_RUNS`).
    pub fn with_gateway_max_runs(mut self, max: Option<i64>) -> Self {
        self.gateway_max_runs = max.filter(|n| *n > 0);
        self
    }

    /// Uses `config` for the AI monster generator instead of the `NANOBANANA_*` environment (with a
    /// fresh daily count).
    pub fn with_monster_gen_config(mut self, config: MonsterGenConfig) -> Self {
        self.monster_gen = Arc::new(MonsterGenerator::new(config));
        self
    }

    /// Uses `config` for the character gallery's pixelator.
    pub fn with_pixelator_config(mut self, config: PixelatorConfig) -> Self {
        self.pixelator = Arc::new(Pixelator::new(config));
        self
    }

    /// Uses `tuning` for the gallery worker (tests shorten the waits).
    pub fn with_gallery_tuning(mut self, tuning: GalleryTuning) -> Self {
        self.gallery_tuning = tuning;
        self
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<SystemEvent> {
        self.events.subscribe()
    }

    pub fn emit_event(&self, event: SystemEvent) {
        self.life_ops.emit_event(event);
    }
}
