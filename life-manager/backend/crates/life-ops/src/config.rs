//! Configuration for `hermes-life-ops` repositories and engines.

use std::path::{Path, PathBuf};

/// Reads a path from the environment. Relative paths are taken relative to the folder holding the
/// `.env` they came from (the repository root, nearest `.env` up from the working directory), which is
/// how the crawlers and scripts read the same `.env`. Without this, `cargo run` in
/// life-manager/backend would look for `data/second-brain` under life-manager/backend.
/// Absolute paths (containers, the e2e harness) are used as they are; empty values count as unset.
pub fn path_from_env(key: &str) -> Option<PathBuf> {
    let raw = std::env::var(key).ok()?;
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let path = PathBuf::from(raw);
    if path.is_absolute() {
        return Some(path);
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let base = cwd
        .ancestors()
        .find(|dir| dir.join(".env").is_file())
        .map(Path::to_path_buf)
        .unwrap_or(cwd);
    Some(base.join(path))
}

use crate::test_support::TestDb;

#[derive(Debug, Clone)]
pub struct LifeOpsConfig {
    pub database_url: String,
    pub redis_url: Option<String>,
    pub second_brain_dir: PathBuf,
    pub youtube_lists_db: PathBuf,
    pub youtube_lists_notes_dir: PathBuf,
    pub admin_user: String,
    pub admin_password: String,
    pub bootstrap_pat: Option<String>,
    pub require_web_login: bool,
    pub public_base_url: String,
    pub fx_api_url: Option<String>,
    pub quote_api_url: Option<String>,
    /// Yahoo chart API base (`MARKET_DATA_URL`, e.g. `https://query1.finance.yahoo.com`).
    /// `None` = market data disabled (legacy `QUOTE_API_URL` path and synthetic candles).
    pub market_data_url: Option<String>,
    /// Banco Central SGS base (`BCB_SGS_URL`, e.g. `https://api.bcb.gov.br`): CDI and IPCA.
    /// `None` = no CDI/IPCA benchmarks or CDI-indexed growth.
    pub bcb_sgs_url: Option<String>,
    /// Tesouro Transparente's price CSV (`TESOURO_PRICES_URL`). `None` = no Tesouro Direto prices.
    pub tesouro_prices_url: Option<String>,
    /// Seconds between market-data worker passes (`MARKET_REFRESH_SECS`, default 900, min 60).
    pub market_refresh_secs: u64,
    pub hermes_gateway_url: String,
}

impl Default for LifeOpsConfig {
    fn default() -> Self {
        Self::from_env()
    }
}

impl LifeOpsConfig {
    pub fn from_env() -> Self {
        let database_url = std::env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgres://hermes:hermes@127.0.0.1:5432/hermes_os".to_string());
        let redis_url = std::env::var("REDIS_URL")
            .ok()
            .or_else(|| Some("redis://127.0.0.1:6379".to_string()));
        let manifest_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .unwrap_or_else(|| std::path::Path::new("."));
        let repo_root = if manifest_root.join("data").exists() {
            manifest_root
        } else {
            manifest_root.parent().unwrap_or(manifest_root)
        };
        let second_brain_dir = path_from_env("SECOND_BRAIN_DIR").unwrap_or_else(|| repo_root.join("data/second-brain"));
        let youtube_lists_db = path_from_env("YOUTUBE_LISTS_DB").unwrap_or_else(|| repo_root.join("data/database/youtube-lists.sqlite"));
        let youtube_lists_notes_dir = path_from_env("YOUTUBE_LISTS_NOTES_DIR").unwrap_or_else(|| repo_root.join("data/knowledge-data/youtube"));
        let admin_user = std::env::var("HERMES_ADMIN_USER")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "operator".to_string());
        let admin_password = std::env::var("HERMES_ADMIN_PASSWORD")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "hermes-os-local".to_string());
        let bootstrap_pat = std::env::var("HERMES_BOOTSTRAP_PAT")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let require_web_login = std::env::var("REQUIRE_WEB_LOGIN")
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(false);
        let public_base_url = std::env::var("PUBLIC_BASE_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:8080".to_string());
        let fx_api_url = std::env::var("FX_API_URL").ok().filter(|v| !v.trim().is_empty());
        let quote_api_url = std::env::var("QUOTE_API_URL").ok().filter(|v| !v.trim().is_empty());
        let url_setting = |key: &str| {
            std::env::var(key)
                .ok()
                .map(|v| v.trim().trim_end_matches('/').to_string())
                .filter(|v| !v.is_empty())
        };
        let market_data_url = url_setting("MARKET_DATA_URL");
        let bcb_sgs_url = url_setting("BCB_SGS_URL");
        let tesouro_prices_url = std::env::var("TESOURO_PRICES_URL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let market_refresh_secs = std::env::var("MARKET_REFRESH_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(900)
            .max(60);
        let hermes_gateway_url = std::env::var("HERMES_GATEWAY_URL")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:8642/v1".to_string());

        Self {
            database_url,
            redis_url,
            second_brain_dir,
            youtube_lists_db,
            youtube_lists_notes_dir,
            admin_user,
            admin_password,
            bootstrap_pat,
            require_web_login,
            public_base_url,
            fx_api_url,
            quote_api_url,
            market_data_url,
            bcb_sgs_url,
            tesouro_prices_url,
            market_refresh_secs,
            hermes_gateway_url,
        }
    }

    pub fn from_test_db(test_db: &TestDb) -> Self {
        Self {
            database_url: format!("postgres://hermes:hermes@127.0.0.1:5432/{}", test_db.db_name),
            redis_url: Some("redis://127.0.0.1:6379".to_string()),
            second_brain_dir: test_db.second_brain_dir.clone(),
            youtube_lists_db: test_db.youtube_lists_db.clone(),
            youtube_lists_notes_dir: test_db.youtube_lists_notes_dir.clone(),
            admin_user: "operator".to_string(),
            admin_password: "hermes-os-local".to_string(),
            bootstrap_pat: None,
            require_web_login: false,
            public_base_url: "http://127.0.0.1:8080".to_string(),
            fx_api_url: None,
            quote_api_url: None,
            // Tests never reach a real provider: point these at a local mock server.
            market_data_url: None,
            bcb_sgs_url: None,
            tesouro_prices_url: None,
            market_refresh_secs: 900,
            hermes_gateway_url: "http://127.0.0.1:8642/v1".to_string(),
        }
    }
}
