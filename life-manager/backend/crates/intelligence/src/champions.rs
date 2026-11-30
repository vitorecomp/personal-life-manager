//! Champions: knights with their own Hermes profile (`knight-<slug>`) and their own MCP identity.
//!
//! A default knight runs on the main Hermes profile and shares its tools and its MCP identity (the
//! shared `PLM_MCP_TOKEN`, under the guild policy). A champion gets a profile the app writes into
//! the gateway's profiles folder (`HERMES_PROFILES_DIR`, the host's
//! `data/database/hermes-mds/profiles`, mounted read-write into the intelligence service and the
//! monolith only):
//!
//! - `config.yaml`: the main profile's `model:` block and `_config_version` (read from the main
//!   `config.yaml`, mounted read-only as `HERMES_MAIN_CONFIG`; `HERMES_CHAMPION_MODEL` /
//!   `HERMES_CHAMPION_PROVIDER` when that file is not available) and `mcp_servers.plm` pointing at
//!   the app's `/mcp` as the hermes container reaches it (`PLM_MCP_URL`, default
//!   `http://127.0.0.1:${PORT_PREFIX}8080/mcp`, the edge) with
//!   `Authorization: "Bearer ${PLM_MCP_TOKEN}"` (Hermes fills it in from the profile's `.env`);
//! - `.env` (mode 600): `API_SERVER_KEY` (40 random characters; the gateway's `/p/knight-<slug>/`
//!   routes accept only it), `PLM_MCP_TOKEN` (the champion's own MCP token: the database keeps only
//!   its SHA-256) and the provider key as a literal value (`GEMINI_API_KEY` from this process's
//!   environment: a profile `.env` does not resolve `${VAR}` from the container);
//! - `SOUL.md`: the knight's instructions and briefing; an empty `skills/`.
//!
//! The profile is built in `profiles/.staging-<profile>-<random>/` (the gateway ignores
//! dot-folders), fsynced, then renamed into place. Demoting (or deleting) a champion renames the
//! folder to `profiles/.archived/knight-<slug>-<timestamp>/`; nothing is ever deleted. Rotating the
//! MCP token writes the new token under a new server name (`plm_v2`, `plm_v3`, ...), because Hermes
//! keeps its MCP connection per server name and would not pick a new header up otherwise. Keys are
//! read from the profile's `.env` when a call needs them and never logged.

use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

use chrono::{DateTime, Utc};
use hermes_domain::{Agent, ApiError, ChampionResponse, PromoteAgentRequest};
use hermes_kit::auth::{MCP_TOKEN_PREFIX, sha256_hex};
use rand::{Rng, RngCore, distr::Alphanumeric};

use crate::knights::IntoAgentLookup;
use crate::service::IntelligenceService;

/// Prefix of a champion's Hermes profile name.
pub const CHAMPION_PROFILE_PREFIX: &str = "knight-";
/// Length of a champion profile's `API_SERVER_KEY`.
pub const API_SERVER_KEY_LEN: usize = 40;
/// Folder (inside the profiles folder) archived champion profiles move to.
pub const ARCHIVE_DIR: &str = ".archived";
/// Prefix of the folder a profile is built in before it is renamed into place.
pub const STAGING_PREFIX: &str = ".staging-";
/// The MCP server name of a fresh champion profile (`mcp_servers.plm`).
pub const MCP_SERVER_BASE_NAME: &str = "plm";

/// Where champions are provisioned and how their profile reaches the app.
#[derive(Clone, Default)]
pub struct ChampionConfig {
    /// The gateway's profiles folder (`HERMES_PROFILES_DIR`); champions are refused without it.
    pub profiles_dir: Option<PathBuf>,
    /// The main profile's `config.yaml`, read-only (`HERMES_MAIN_CONFIG`).
    pub main_config_path: Option<PathBuf>,
    /// The app's `/mcp` as the hermes container reaches it (`PLM_MCP_URL`).
    pub mcp_url: String,
    /// The shared MCP identity's token (`PLM_MCP_TOKEN`, the main profile's `mcp_servers` entry).
    pub shared_mcp_token: Option<String>,
    /// Provider key written literally into each champion's `.env` (`GEMINI_API_KEY`).
    pub gemini_api_key: Option<String>,
    /// `model.default` / `model.provider` when the main config is not available
    /// (`HERMES_CHAMPION_MODEL`, `HERMES_CHAMPION_PROVIDER`).
    pub fallback_model: Option<String>,
    pub fallback_provider: Option<String>,
}

impl std::fmt::Debug for ChampionConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ChampionConfig")
            .field("profiles_dir", &self.profiles_dir)
            .field("main_config_path", &self.main_config_path)
            .field("mcp_url", &self.mcp_url)
            .field(
                "shared_mcp_token",
                &self.shared_mcp_token.as_ref().map(|_| "<set>"),
            )
            .field(
                "gemini_api_key",
                &self.gemini_api_key.as_ref().map(|_| "<set>"),
            )
            .field("fallback_model", &self.fallback_model)
            .field("fallback_provider", &self.fallback_provider)
            .finish()
    }
}

/// `PLM_MCP_URL`, else the edge on this host: `http://127.0.0.1:<PORT_PREFIX>8080/mcp`.
pub fn default_mcp_url() -> String {
    if let Some(url) = hermes_kit::config::env_trimmed("PLM_MCP_URL") {
        return url;
    }
    let prefix = hermes_kit::config::env_trimmed("PORT_PREFIX")
        .filter(|p| p.len() == 1 && p.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or_default();
    format!("http://127.0.0.1:{prefix}8080/mcp")
}

impl ChampionConfig {
    pub fn from_env() -> Self {
        let shared_mcp_token = hermes_kit::config::env_trimmed("PLM_MCP_TOKEN");
        if shared_mcp_token
            .as_deref()
            .is_some_and(|t| !t.starts_with(MCP_TOKEN_PREFIX))
        {
            tracing::warn!(
                "PLM_MCP_TOKEN does not start with `{MCP_TOKEN_PREFIX}`: /mcp will refuse it (generate one with `echo {MCP_TOKEN_PREFIX}$(openssl rand -hex 32)`)"
            );
        }
        Self {
            profiles_dir: hermes_life_ops::config::path_from_env("HERMES_PROFILES_DIR"),
            main_config_path: hermes_life_ops::config::path_from_env("HERMES_MAIN_CONFIG"),
            mcp_url: default_mcp_url(),
            shared_mcp_token,
            gemini_api_key: hermes_kit::config::env_trimmed("GEMINI_API_KEY"),
            fallback_model: hermes_kit::config::env_trimmed("HERMES_CHAMPION_MODEL"),
            fallback_provider: hermes_kit::config::env_trimmed("HERMES_CHAMPION_PROVIDER"),
        }
    }

    /// Champions provisioned into `profiles_dir` (tests: a temporary folder), nothing else set.
    pub fn for_profiles_dir(profiles_dir: impl Into<PathBuf>) -> Self {
        Self {
            profiles_dir: Some(profiles_dir.into()),
            mcp_url: "http://127.0.0.1:8080/mcp".to_string(),
            ..Self::default()
        }
    }
}

// =============================================================================
// Names, keys, tokens
// =============================================================================

/// `knight-<slug>`.
pub fn champion_profile_name(slug: &str) -> String {
    format!("{CHAMPION_PROFILE_PREFIX}{slug}")
}

/// Whether `name` is a champion profile name the app may touch (`knight-` + `[a-z0-9-]`, no dots
/// or slashes: it becomes a folder name).
pub fn is_valid_champion_profile(name: &str) -> bool {
    name.strip_prefix(CHAMPION_PROFILE_PREFIX)
        .is_some_and(|rest| {
            !rest.is_empty()
                && name.len() <= 120
                && rest
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
}

/// 40 random alphanumeric characters (a profile's `API_SERVER_KEY`).
pub fn generate_api_server_key() -> String {
    rand::rng()
        .sample_iter(&Alphanumeric)
        .take(API_SERVER_KEY_LEN)
        .map(char::from)
        .collect()
}

/// `plm_mcp_` + 48 random hex characters (a champion's MCP token).
pub fn generate_mcp_token() -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut bytes);
    format!("{MCP_TOKEN_PREFIX}{}", hex::encode(bytes))
}

/// What `agents.mcp_token_sha256` stores for a token.
pub fn mcp_token_sha256(token: &str) -> String {
    sha256_hex(token.trim())
}

fn random_suffix() -> String {
    let mut bytes = [0u8; 4];
    rand::rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

// =============================================================================
// File contents
// =============================================================================

/// The main profile's model settings, as copied into a champion's `config.yaml`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelSettings {
    /// The `model:` block (YAML, starting with `model:`), comment lines dropped.
    pub model_block: String,
    /// `_config_version` of the main config, when it has one.
    pub config_version: Option<String>,
}

fn top_level_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(key)?;
    let rest = rest.trim_start_matches([' ', '\t']).strip_prefix(':')?;
    Some(rest)
}

fn strip_yaml_comment(value: &str) -> &str {
    // A ` #` outside quotes starts a comment; values here are plain scalars or simple quoted ones.
    let mut in_single = false;
    let mut in_double = false;
    let bytes = value.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        match b {
            b'\'' if !in_double => in_single = !in_single,
            b'"' if !in_single => in_double = !in_double,
            b'#' if !in_single && !in_double && (i == 0 || bytes[i - 1].is_ascii_whitespace()) => {
                return value[..i].trim_end();
            }
            _ => {}
        }
    }
    value.trim_end()
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start_matches([' ', '\t']).len()
}

fn starts_block_scalar(line: &str) -> bool {
    let value = strip_yaml_comment(line.trim_end());
    let Some((_, after)) = value.split_once(':') else {
        return false;
    };
    let v = after.trim();
    let mut chars = v.chars();
    matches!(chars.next(), Some('|' | '>'))
        && chars.all(|c| c == '+' || c == '-' || c.is_ascii_digit())
}

/// The top-level `model:` block and `_config_version` of a Hermes `config.yaml` (text-level: top-level
/// keys start at column 0; comment-only lines are dropped, block scalars kept verbatim). `None`
/// when the file has no `model:` key.
pub fn extract_model_settings(config_text: &str) -> Option<ModelSettings> {
    let lines: Vec<&str> = config_text.lines().collect();
    let mut config_version = None;
    let mut model_block: Option<String> = None;
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        if let Some(v) = top_level_value(line, "_config_version") {
            let v = strip_yaml_comment(v).trim().trim_matches(['"', '\'']);
            if !v.is_empty() {
                config_version = Some(v.to_string());
            }
        } else if let Some(v) = top_level_value(line, "model") {
            let inline = strip_yaml_comment(v).trim();
            if !inline.is_empty() {
                model_block = Some(format!("model: {inline}"));
                i += 1;
                continue;
            }
            let mut kept = vec!["model:".to_string()];
            let mut block_scalar_indent: Option<usize> = None;
            let mut j = i + 1;
            while j < lines.len() {
                let l = lines[j];
                let blank = l.trim().is_empty();
                let col0 = !blank && indent_of(l) == 0;
                if let Some(ind) = block_scalar_indent {
                    if blank || indent_of(l) > ind {
                        kept.push(l.trim_end().to_string());
                        j += 1;
                        continue;
                    }
                    block_scalar_indent = None;
                }
                if col0 && !l.trim_start().starts_with('#') {
                    break;
                }
                if blank || l.trim_start().starts_with('#') {
                    j += 1;
                    continue;
                }
                if starts_block_scalar(l) {
                    block_scalar_indent = Some(indent_of(l));
                }
                kept.push(l.trim_end().to_string());
                j += 1;
            }
            while kept.len() > 1 && kept.last().is_some_and(|l| l.trim().is_empty()) {
                kept.pop();
            }
            if kept.len() > 1 {
                model_block = Some(kept.join("\n"));
            }
            i = j;
            continue;
        }
        i += 1;
    }
    model_block.map(|model_block| ModelSettings {
        model_block,
        config_version,
    })
}

/// A YAML double-quoted scalar (JSON string syntax is valid YAML).
fn yaml_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
}

/// Model settings from `HERMES_CHAMPION_MODEL` / `HERMES_CHAMPION_PROVIDER`.
pub fn fallback_model_settings(model: &str, provider: Option<&str>) -> ModelSettings {
    let mut block = format!("model:\n  default: {}", yaml_str(model.trim()));
    if let Some(p) = provider.map(str::trim).filter(|p| !p.is_empty()) {
        block.push_str(&format!("\n  provider: {}", yaml_str(p)));
    }
    ModelSettings {
        model_block: block,
        config_version: None,
    }
}

/// A champion profile's `config.yaml`.
pub fn render_champion_config(
    agent_name: &str,
    slug: &str,
    settings: &ModelSettings,
    mcp_url: &str,
    mcp_server_name: &str,
) -> String {
    let name: String = agent_name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let mut out = format!(
        "# Champion profile of the knight \"{}\" ({slug}), written by Personal Life Manager.\n\
         # Promote, token rotation and edits of the knight rewrite this file: change the knight in the app.\n",
        name.trim()
    );
    out.push_str(settings.model_block.trim_end());
    out.push('\n');
    if let Some(v) = settings.config_version.as_deref() {
        out.push_str(&format!("_config_version: {v}\n"));
    }
    out.push_str("mcp_servers:\n");
    out.push_str(&format!("  {mcp_server_name}:\n"));
    out.push_str(&format!("    url: {}\n", yaml_str(mcp_url)));
    out.push_str("    headers:\n");
    out.push_str("      Authorization: \"Bearer ${PLM_MCP_TOKEN}\"\n");
    out
}

fn env_value(raw: &str) -> String {
    let safe = !raw.is_empty()
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-.:/+=@,".contains(c));
    if safe {
        raw.to_string()
    } else {
        format!("\"{}\"", raw.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

/// A champion profile's `.env`.
pub fn render_champion_env(
    api_server_key: &str,
    mcp_token: &str,
    gemini_api_key: Option<&str>,
) -> String {
    let mut out = String::from(
        "# Champion profile secrets, written by Personal Life Manager (mode 600; never synced to Dropbox).\n",
    );
    out.push_str(&format!("API_SERVER_KEY={}\n", env_value(api_server_key)));
    out.push_str(&format!("PLM_MCP_TOKEN={}\n", env_value(mcp_token)));
    if let Some(key) = gemini_api_key.map(str::trim).filter(|k| !k.is_empty()) {
        out.push_str(&format!("GEMINI_API_KEY={}\n", env_value(key)));
    }
    out
}

/// A champion profile's `SOUL.md`: the knight's instructions and briefing.
pub fn render_champion_soul(system_prompt: &str, briefing: Option<&str>) -> String {
    let mut out = system_prompt.trim().to_string();
    if let Some(b) = briefing.map(str::trim).filter(|b| !b.is_empty()) {
        out.push_str("\n\n## Briefing\n");
        out.push_str(b);
    }
    out.push('\n');
    out
}

/// `KEY=value` pairs of a `.env` file (comments, blank lines and `export ` skipped, quotes removed).
pub fn parse_env_file(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let l = line.trim();
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        let l = l.strip_prefix("export ").unwrap_or(l);
        let Some((k, v)) = l.split_once('=') else {
            continue;
        };
        let v = v.trim();
        let v = if v.len() >= 2
            && ((v.starts_with('"') && v.ends_with('"'))
                || (v.starts_with('\'') && v.ends_with('\'')))
        {
            let inner = &v[1..v.len() - 1];
            if v.starts_with('"') {
                inner.replace("\\\"", "\"").replace("\\\\", "\\")
            } else {
                inner.to_string()
            }
        } else {
            v.to_string()
        };
        out.insert(k.trim().to_string(), v);
    }
    out
}

/// The app's MCP server name in a champion `config.yaml` (`plm` or `plm_vN`).
pub fn mcp_server_name_in_config(config_text: &str) -> Option<String> {
    let mut in_servers = false;
    for line in config_text.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        if indent_of(line) == 0 {
            in_servers = top_level_value(line, "mcp_servers").is_some();
            continue;
        }
        if in_servers {
            let key = line.trim().trim_end_matches(':');
            if key == MCP_SERVER_BASE_NAME
                || key
                    .strip_prefix("plm_v")
                    .is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
            {
                return Some(key.to_string());
            }
        }
    }
    None
}

/// The server name after a token rotation: `plm` -> `plm_v2` -> `plm_v3` ...
pub fn next_mcp_server_name(current: Option<&str>) -> String {
    let n = current
        .and_then(|c| c.strip_prefix("plm_v"))
        .and_then(|n| n.parse::<u32>().ok())
        .unwrap_or(1);
    format!("plm_v{}", n + 1)
}

// =============================================================================
// Files on disk (blocking; called through spawn_blocking)
// =============================================================================

/// One file of a profile: name, content, unix mode.
#[derive(Debug, Clone)]
pub struct ProfileFile {
    pub name: &'static str,
    pub content: String,
    pub mode: u32,
}

/// The files of a freshly provisioned profile.
pub fn champion_profile_files(config_yaml: String, env: String, soul: String) -> Vec<ProfileFile> {
    vec![
        ProfileFile {
            name: "config.yaml",
            content: config_yaml,
            mode: 0o644,
        },
        ProfileFile {
            name: ".env",
            content: env,
            mode: 0o600,
        },
        ProfileFile {
            name: "SOUL.md",
            content: soul,
            mode: 0o644,
        },
    ]
}

fn create_dir_private(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn write_new_file(path: &Path, content: &str, mode: u32) -> io::Result<()> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = opts.open(path)?;
    file.write_all(content.as_bytes())?;
    file.sync_all()?;
    // The umask may have narrowed the mode; set it exactly.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

fn sync_dir(path: &Path) -> io::Result<()> {
    fs::File::open(path)?.sync_all()
}

/// Builds `profile` in a staging folder and renames it into `profiles_dir/<profile>`. A folder
/// already there (a leftover) is archived first; returns its archive name.
pub fn write_profile_atomically(
    profiles_dir: &Path,
    profile: &str,
    files: &[ProfileFile],
    now: DateTime<Utc>,
) -> io::Result<Option<String>> {
    if !is_valid_champion_profile(profile) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("invalid champion profile name {profile:?}"),
        ));
    }
    fs::create_dir_all(profiles_dir)?;
    let staging = profiles_dir.join(format!("{STAGING_PREFIX}{profile}-{}", random_suffix()));
    create_dir_private(&staging)?;
    let built = (|| {
        for f in files {
            write_new_file(&staging.join(f.name), &f.content, f.mode)?;
        }
        create_dir_private(&staging.join("skills"))?;
        sync_dir(&staging)
    })();
    if let Err(e) = built {
        // Only our own half-built staging folder goes away.
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    let target = profiles_dir.join(profile);
    let archived = if fs::symlink_metadata(&target).is_ok() {
        archive_profile(profiles_dir, profile, now)?
    } else {
        None
    };
    if let Err(e) = fs::rename(&staging, &target) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    sync_dir(profiles_dir)?;
    Ok(archived)
}

/// Moves `profiles_dir/<profile>` to `profiles_dir/.archived/<profile>-<timestamp>`; `None` when
/// there is no such folder. Never deletes anything.
pub fn archive_profile(
    profiles_dir: &Path,
    profile: &str,
    now: DateTime<Utc>,
) -> io::Result<Option<String>> {
    if !is_valid_champion_profile(profile) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("invalid champion profile name {profile:?}"),
        ));
    }
    let src = profiles_dir.join(profile);
    if fs::symlink_metadata(&src).is_err() {
        return Ok(None);
    }
    let archive_root = profiles_dir.join(ARCHIVE_DIR);
    if fs::symlink_metadata(&archive_root).is_err() {
        create_dir_private(&archive_root)?;
    }
    let stamp = now.format("%Y%m%dT%H%M%SZ");
    let mut name = format!("{profile}-{stamp}");
    if fs::symlink_metadata(archive_root.join(&name)).is_ok() {
        name = format!("{name}-{}", random_suffix());
    }
    fs::rename(&src, archive_root.join(&name))?;
    sync_dir(&archive_root)?;
    sync_dir(profiles_dir)?;
    Ok(Some(format!("{ARCHIVE_DIR}/{name}")))
}

/// Replaces one file of an existing profile (temporary file in the same folder, fsync, rename), so
/// Hermes never reads a half-written file and the rest of the profile (its sessions, memories)
/// stays as it is.
pub fn replace_profile_file(
    profile_dir: &Path,
    name: &str,
    content: &str,
    mode: u32,
) -> io::Result<()> {
    let tmp = profile_dir.join(format!(".{name}.tmp-{}", random_suffix()));
    if let Err(e) = write_new_file(&tmp, content, mode) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = fs::rename(&tmp, profile_dir.join(name)) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    sync_dir(profile_dir)
}

fn io_error(context: &str, e: io::Error) -> ApiError {
    ApiError::internal(format!("{context}: {e}"))
}

// =============================================================================
// The service side
// =============================================================================

/// What a champion's profile is made of, before it is written.
struct ProfilePlan {
    config_yaml: String,
    env: String,
    soul: String,
    mcp_server_name: String,
    token_sha256: Option<String>,
}

impl IntelligenceService {
    /// The profiles folder, or 409 when champions are not configured.
    pub fn champion_profiles_dir(&self) -> Result<PathBuf, ApiError> {
        self.champions.profiles_dir.clone().ok_or_else(|| {
            ApiError::conflict(
                "Champions need the Hermes profiles folder: set HERMES_PROFILES_DIR (podman-compose.yml mounts data/database/hermes-mds/profiles)",
            )
        })
    }

    /// The model settings champions copy: the main profile's `config.yaml` (`HERMES_MAIN_CONFIG`),
    /// else `HERMES_CHAMPION_MODEL` / `HERMES_CHAMPION_PROVIDER`, else `existing` (a champion's own
    /// config, on a refresh).
    async fn champion_model_settings(
        &self,
        existing: Option<&str>,
    ) -> Result<ModelSettings, ApiError> {
        if let Some(path) = self.champions.main_config_path.clone() {
            match tokio::fs::read_to_string(&path).await {
                Ok(text) => {
                    if let Some(s) = extract_model_settings(&text) {
                        return Ok(s);
                    }
                    tracing::warn!(path = %path.display(), "main Hermes config has no `model:` block");
                }
                Err(e) => {
                    tracing::warn!(path = %path.display(), error = %e, "cannot read the main Hermes config")
                }
            }
        }
        if let Some(model) = self.champions.fallback_model.as_deref() {
            return Ok(fallback_model_settings(
                model,
                self.champions.fallback_provider.as_deref(),
            ));
        }
        if let Some(s) = existing.and_then(extract_model_settings) {
            return Ok(s);
        }
        Err(ApiError::conflict(
            "Cannot tell which model a champion should use: mount the main Hermes config.yaml (HERMES_MAIN_CONFIG) or set HERMES_CHAMPION_MODEL",
        ))
    }

    /// A champion's `API_SERVER_KEY`, read from its profile's `.env` (never cached or logged).
    pub async fn read_champion_api_key(&self, agent: &Agent) -> Option<String> {
        let profile = agent.hermes_profile.as_deref()?.trim().to_string();
        if !agent.is_champion || !is_valid_champion_profile(&profile) {
            return None;
        }
        let dir = self.champions.profiles_dir.clone()?;
        let text = tokio::fs::read_to_string(dir.join(&profile).join(".env"))
            .await
            .ok()?;
        parse_env_file(&text)
            .remove("API_SERVER_KEY")
            .filter(|k| !k.trim().is_empty())
    }

    async fn champion_has_active_run(&self, agent_id: uuid::Uuid) -> Result<bool, ApiError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM agent_runs WHERE agent_id = $1 AND is_dry_run = FALSE \
             AND status IN ('queued', 'running', 'waiting_for_approval', 'stopping'))",
        )
        .bind(agent_id)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn plan_profile(
        &self,
        agent: &Agent,
        existing_config: Option<&str>,
        existing_env: Option<&HashMap<String, String>>,
        rotate: bool,
    ) -> Result<ProfilePlan, ApiError> {
        let settings = self.champion_model_settings(existing_config).await?;
        let current_name = existing_config.and_then(mcp_server_name_in_config);
        let existing_token = existing_env
            .and_then(|e| e.get("PLM_MCP_TOKEN"))
            .filter(|t| t.starts_with(MCP_TOKEN_PREFIX))
            .cloned();
        let (mcp_server_name, token, token_sha256) = match (rotate, existing_token) {
            (false, Some(token)) => (
                current_name.unwrap_or_else(|| MCP_SERVER_BASE_NAME.to_string()),
                token,
                None,
            ),
            (rotate, _) => {
                let token = generate_mcp_token();
                let sha = mcp_token_sha256(&token);
                let name = if rotate && existing_config.is_some() {
                    next_mcp_server_name(current_name.as_deref())
                } else {
                    current_name.unwrap_or_else(|| MCP_SERVER_BASE_NAME.to_string())
                };
                (name, token, Some(sha))
            }
        };
        let api_key = existing_env
            .and_then(|e| e.get("API_SERVER_KEY"))
            .filter(|k| k.len() >= 16)
            .cloned()
            .unwrap_or_else(generate_api_server_key);
        let plan = ProfilePlan {
            config_yaml: render_champion_config(
                &agent.name,
                &agent.slug,
                &settings,
                &self.champions.mcp_url,
                &mcp_server_name,
            ),
            env: render_champion_env(&api_key, &token, self.champions.gemini_api_key.as_deref()),
            soul: render_champion_soul(&agent.system_prompt, agent.briefing.as_deref()),
            mcp_server_name,
            token_sha256,
        };
        Ok(plan)
    }

    /// `POST /api/agents/{id}/promote`: provisions the knight's profile and makes it a champion. On a
    /// champion: rewrites its config and SOUL (keeping its token), or issues a new token
    /// (`rotate_token`). A run already on the gateway keeps the profile it was sent to.
    pub async fn promote_agent(
        &self,
        lookup: impl IntoAgentLookup,
        req: PromoteAgentRequest,
    ) -> Result<ChampionResponse, ApiError> {
        let _guard = self.champion_lock.lock().await;
        let agent = self.fetch_raw_agent(lookup).await?;
        let profiles_dir = self.champion_profiles_dir()?;
        let profile = champion_profile_name(&agent.slug);
        if !is_valid_champion_profile(&profile) {
            return Err(ApiError::bad_request(format!(
                "Knight slug '{}' cannot name a Hermes profile",
                agent.slug
            )));
        }
        let profile_dir = profiles_dir.join(&profile);
        let rotate = req.rotate_token.unwrap_or(false);
        let existing_config = tokio::fs::read_to_string(profile_dir.join("config.yaml"))
            .await
            .ok();
        let existing_env = tokio::fs::read_to_string(profile_dir.join(".env"))
            .await
            .ok()
            .map(|t| parse_env_file(&t));

        // A champion whose profile is in place: rewrite its files one by one (its Hermes state, the
        // sessions and memories in the folder, stays).
        if agent.is_champion && existing_config.is_some() && existing_env.is_some() {
            let plan = self
                .plan_profile(
                    &agent,
                    existing_config.as_deref(),
                    existing_env.as_ref(),
                    rotate,
                )
                .await?;
            let dir = profile_dir.clone();
            let files = champion_profile_files(plan.config_yaml, plan.env, plan.soul);
            tokio::task::spawn_blocking(move || -> io::Result<()> {
                // The token first: a config naming a new server must find its token in place.
                for f in files.iter().rev() {
                    replace_profile_file(&dir, f.name, &f.content, f.mode)?;
                }
                Ok(())
            })
            .await
            .map_err(|e| ApiError::internal(format!("profile writer stopped: {e}")))?
            .map_err(|e| io_error("Cannot update the champion profile", e))?;
            if let Some(sha) = plan.token_sha256.as_deref() {
                self.set_champion_row(agent.id, true, Some(&profile), Some(sha))
                    .await?;
            }
            let agent = self.get_agent(agent.id).await?;
            return Ok(ChampionResponse {
                agent,
                hermes_profile: Some(profile),
                action: if plan.token_sha256.is_some() {
                    "rotated"
                } else {
                    "refreshed"
                }
                .to_string(),
                archived_as: None,
                mcp_server_name: Some(plan.mcp_server_name),
            });
        }

        // A fresh profile (a leftover folder of the same name is archived first).
        let plan = self.plan_profile(&agent, None, None, true).await?;
        let files = champion_profile_files(plan.config_yaml, plan.env, plan.soul);
        let dir = profiles_dir.clone();
        let name = profile.clone();
        let now = Utc::now();
        let archived =
            tokio::task::spawn_blocking(move || write_profile_atomically(&dir, &name, &files, now))
                .await
                .map_err(|e| ApiError::internal(format!("profile writer stopped: {e}")))?
                .map_err(|e| io_error("Cannot write the champion profile", e))?;
        let sha = plan.token_sha256.clone().unwrap_or_default();
        if let Err(e) = self
            .set_champion_row(agent.id, true, Some(&profile), Some(&sha))
            .await
        {
            // Undo the folder: archive it, the knight stays a default knight.
            let dir = profiles_dir.clone();
            let name = profile.clone();
            let _ =
                tokio::task::spawn_blocking(move || archive_profile(&dir, &name, Utc::now())).await;
            return Err(e);
        }
        tracing::info!(knight = %agent.slug, profile = %profile, "champion provisioned");
        let agent = self.get_agent(agent.id).await?;
        Ok(ChampionResponse {
            agent,
            hermes_profile: Some(profile),
            action: "provisioned".to_string(),
            archived_as: archived,
            mcp_server_name: Some(plan.mcp_server_name),
        })
    }

    async fn set_champion_row(
        &self,
        agent_id: uuid::Uuid,
        is_champion: bool,
        profile: Option<&str>,
        token_sha256: Option<&str>,
    ) -> Result<(), ApiError> {
        sqlx::query(
            "UPDATE agents SET is_champion = $2, hermes_profile = $3, mcp_token_sha256 = $4, \
             version = version + 1, updated_at = NOW() WHERE id = $1",
        )
        .bind(agent_id)
        .bind(is_champion)
        .bind(profile)
        .bind(token_sha256)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Archives a champion's profile folder (demote, delete). `Ok(None)` when there was none.
    async fn archive_champion_profile(&self, agent: &Agent) -> Result<Option<String>, ApiError> {
        let profile = agent
            .hermes_profile
            .clone()
            .filter(|p| is_valid_champion_profile(p))
            .unwrap_or_else(|| champion_profile_name(&agent.slug));
        let Some(dir) = self.champions.profiles_dir.clone() else {
            tracing::warn!(knight = %agent.slug, "HERMES_PROFILES_DIR unset: the champion profile was not archived");
            return Ok(None);
        };
        tokio::task::spawn_blocking(move || archive_profile(&dir, &profile, Utc::now()))
            .await
            .map_err(|e| ApiError::internal(format!("profile archiver stopped: {e}")))?
            .map_err(|e| io_error("Cannot archive the champion profile", e))
    }

    /// `POST /api/agents/{id}/demote`: archives the knight's profile and makes it a default knight
    /// again. Refused while the knight has a run on the gateway (stop it first).
    pub async fn demote_agent(
        &self,
        lookup: impl IntoAgentLookup,
    ) -> Result<ChampionResponse, ApiError> {
        let _guard = self.champion_lock.lock().await;
        let agent = self.fetch_raw_agent(lookup).await?;
        if !agent.is_champion {
            return Err(ApiError::conflict(format!(
                "Knight '{}' is not a champion",
                agent.slug
            )));
        }
        if self.champion_has_active_run(agent.id).await? {
            return Err(ApiError::conflict(format!(
                "Knight '{}' is on a run: stop it (or let it finish) before demoting",
                agent.slug
            )));
        }
        let archived = self.archive_champion_profile(&agent).await?;
        self.set_champion_row(agent.id, false, None, None).await?;
        tracing::info!(knight = %agent.slug, archived = ?archived, "champion demoted");
        let agent = self.get_agent(agent.id).await?;
        Ok(ChampionResponse {
            agent,
            hermes_profile: None,
            action: "demoted".to_string(),
            archived_as: archived,
            mcp_server_name: None,
        })
    }

    /// Before a champion is deleted: archive its profile (an unconfigured profiles folder is only
    /// logged; any other failure keeps the knight).
    pub async fn archive_profile_before_delete(&self, agent: &Agent) -> Result<(), ApiError> {
        if !agent.is_champion {
            return Ok(());
        }
        let _guard = self.champion_lock.lock().await;
        if self.champion_has_active_run(agent.id).await? {
            return Err(ApiError::conflict(format!(
                "Knight '{}' is on a run: stop it (or let it finish) before deleting",
                agent.slug
            )));
        }
        self.archive_champion_profile(agent).await.map(|_| ())
    }

    /// After a champion's instructions or briefing changed: rewrite its `SOUL.md` (logged on
    /// failure; the knight's runs carry the instructions anyway).
    pub async fn refresh_champion_soul(&self, agent: &Agent) {
        if !agent.is_champion {
            return;
        }
        let Some(profile) = agent
            .hermes_profile
            .clone()
            .filter(|p| is_valid_champion_profile(p))
        else {
            return;
        };
        let Some(dir) = self.champions.profiles_dir.clone().map(|d| d.join(profile)) else {
            return;
        };
        if tokio::fs::metadata(&dir).await.is_err() {
            return;
        }
        let soul = render_champion_soul(&agent.system_prompt, agent.briefing.as_deref());
        let res = tokio::task::spawn_blocking(move || {
            replace_profile_file(&dir, "SOUL.md", &soul, 0o644)
        })
        .await;
        if !matches!(res, Ok(Ok(()))) {
            tracing::warn!(knight = %agent.slug, "cannot rewrite the champion's SOUL.md");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN_CONFIG: &str = r#"# Hermes Agent CLI Configuration
_config_version: 54

database:
  journal_mode: "wal"  # comment

model:
  # Default model to use
  default: "gemini-3.6-flash"

  # Inference provider selection:
  #   "auto"  - Auto-detect
  provider: "gemini"
  notes: |
    # not a comment: block scalar content
    second line

  # api_key: "your-key-here"
# a column-0 comment inside the block

kanban:
  enabled: true
"#;

    #[test]
    fn model_block_and_version_come_from_the_main_config() {
        let s = extract_model_settings(MAIN_CONFIG).expect("model block");
        assert_eq!(s.config_version.as_deref(), Some("54"));
        assert_eq!(
            s.model_block,
            "model:\n  default: \"gemini-3.6-flash\"\n  provider: \"gemini\"\n  notes: |\n    # not a comment: block scalar content\n    second line"
        );
        assert!(extract_model_settings("kanban:\n  enabled: true\n").is_none());
        let inline = extract_model_settings("model: gemini-x # c\n").unwrap();
        assert_eq!(inline.model_block, "model: gemini-x");
        assert_eq!(inline.config_version, None);
    }

    #[test]
    fn champion_config_env_and_soul_render() {
        let s = extract_model_settings(MAIN_CONFIG).unwrap();
        let cfg = render_champion_config(
            "Sir \"Chronos\"\n",
            "sir-chronos",
            &s,
            "http://127.0.0.1:18080/mcp",
            "plm",
        );
        assert!(cfg.contains("model:\n  default: \"gemini-3.6-flash\"\n  provider: \"gemini\""));
        assert!(cfg.contains("\n_config_version: 54\n"));
        assert!(cfg.ends_with(
            "mcp_servers:\n  plm:\n    url: \"http://127.0.0.1:18080/mcp\"\n    headers:\n      Authorization: \"Bearer ${PLM_MCP_TOKEN}\"\n"
        ));
        assert_eq!(mcp_server_name_in_config(&cfg).as_deref(), Some("plm"));
        assert_eq!(next_mcp_server_name(Some("plm")), "plm_v2");
        assert_eq!(next_mcp_server_name(Some("plm_v2")), "plm_v3");
        assert_eq!(next_mcp_server_name(None), "plm_v2");

        let fallback = fallback_model_settings("gemini-3.6-flash", Some("gemini"));
        assert_eq!(
            fallback.model_block,
            "model:\n  default: \"gemini-3.6-flash\"\n  provider: \"gemini\""
        );

        let env = render_champion_env("A".repeat(40).as_str(), "plm_mcp_abc", Some("AIza key\"x"));
        let parsed = parse_env_file(&env);
        assert_eq!(parsed["API_SERVER_KEY"], "A".repeat(40));
        assert_eq!(parsed["PLM_MCP_TOKEN"], "plm_mcp_abc");
        assert_eq!(parsed["GEMINI_API_KEY"], "AIza key\"x");
        assert!(!render_champion_env("k", "t", None).contains("GEMINI_API_KEY"));

        assert_eq!(
            render_champion_soul("  Be brief. ", Some(" Watch the budget. ")),
            "Be brief.\n\n## Briefing\nWatch the budget.\n"
        );
        assert_eq!(render_champion_soul("Be brief.", None), "Be brief.\n");
    }

    #[test]
    fn names_keys_and_tokens() {
        assert_eq!(champion_profile_name("sir-chronos"), "knight-sir-chronos");
        assert!(is_valid_champion_profile("knight-sir-chronos"));
        for bad in [
            "knight-",
            "knight-../x",
            "knight-A",
            "knight-a/b",
            "other-x",
            "knight-a.b",
        ] {
            assert!(!is_valid_champion_profile(bad), "{bad}");
        }
        let key = generate_api_server_key();
        assert_eq!(key.len(), API_SERVER_KEY_LEN);
        assert!(key.chars().all(|c| c.is_ascii_alphanumeric()));
        let token = generate_mcp_token();
        assert!(token.starts_with(MCP_TOKEN_PREFIX));
        assert_eq!(token.len(), MCP_TOKEN_PREFIX.len() + 48);
        assert_ne!(token, generate_mcp_token());
        assert_eq!(mcp_token_sha256(&token).len(), 64);
    }

    #[test]
    fn profiles_are_staged_renamed_archived_and_files_replaced_in_place() {
        let root = std::env::temp_dir().join(format!("plm-champions-{}", random_suffix()));
        let profiles = root.join("profiles");
        let now = Utc::now();
        let files = |n: &str| {
            champion_profile_files(
                format!("model: {n}\n"),
                "API_SERVER_KEY=k\n".into(),
                "Soul\n".into(),
            )
        };

        // A fresh profile: no staging folder left behind.
        assert_eq!(
            write_profile_atomically(&profiles, "knight-ash", &files("a"), now).unwrap(),
            None
        );
        let dir = profiles.join("knight-ash");
        assert_eq!(fs::read_to_string(dir.join("config.yaml")).unwrap(), "model: a\n");
        assert!(dir.join("skills").is_dir());
        let names = |d: &Path| {
            let mut v: Vec<String> = fs::read_dir(d)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
                .collect();
            v.sort();
            v
        };
        assert_eq!(names(&profiles), vec!["knight-ash"]);

        // A leftover folder of the same name is archived, never deleted.
        fs::write(dir.join("state.db"), "old").unwrap();
        let archived = write_profile_atomically(&profiles, "knight-ash", &files("b"), now)
            .unwrap()
            .expect("leftover archived");
        assert!(archived.starts_with(".archived/knight-ash-"));
        assert_eq!(fs::read_to_string(profiles.join(&archived).join("state.db")).unwrap(), "old");
        assert_eq!(fs::read_to_string(dir.join("config.yaml")).unwrap(), "model: b\n");
        assert_eq!(names(&profiles), vec![".archived", "knight-ash"]);

        // One file replaced in place; the rest of the folder stays.
        fs::write(dir.join("state.db"), "new").unwrap();
        replace_profile_file(&dir, "SOUL.md", "Soul 2\n", 0o644).unwrap();
        assert_eq!(fs::read_to_string(dir.join("SOUL.md")).unwrap(), "Soul 2\n");
        assert_eq!(fs::read_to_string(dir.join("state.db")).unwrap(), "new");
        assert!(names(&dir).iter().all(|n| !n.contains(".tmp-")));

        // Archive (twice in the same second gets a distinct name); a missing profile is a no-op.
        let first = archive_profile(&profiles, "knight-ash", now).unwrap().unwrap();
        assert!(!dir.exists());
        write_profile_atomically(&profiles, "knight-ash", &files("c"), now).unwrap();
        let second = archive_profile(&profiles, "knight-ash", now).unwrap().unwrap();
        assert_ne!(first, second);
        assert_eq!(archive_profile(&profiles, "knight-ash", now).unwrap(), None);
        assert!(write_profile_atomically(&profiles, "../escape", &files("x"), now).is_err());
        assert!(archive_profile(&profiles, "knight-../x", now).is_err());
        assert_eq!(names(&profiles), vec![".archived"]);

        let _ = fs::remove_dir_all(&root);
    }
}
