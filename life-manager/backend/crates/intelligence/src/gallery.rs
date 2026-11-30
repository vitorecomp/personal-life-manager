//! Character gallery (`/api/gallery*`, owned by the intelligence service): the looks of guild
//! knights and visitors (`game_assets` rows of kind `knight` / `visitor`), their raw AI images
//! (`game_asset_sources`), the credits (`gallery_credits`, `gallery_credit_log`) and the
//! generation jobs (`gallery_jobs`).
//!
//! - The 18 code-drawn placeholders (5 archetypes × 2 genders, 4 visitor looks × 2 genders) are
//!   seeded at startup as approved built-ins when their key is missing (never overwritten).
//! - `POST /api/gallery/jobs` reserves one credit per character and queues one job each. A single
//!   worker (the intelligence service, or the monolith) draws them one at a time: the reference
//!   (the base, facing south-east), the portrait bust and six poses through the image model
//!   (`game_ai`, so `NANOBANANA_DAILY_LIMIT` stays a hard cap), each image stored as a source and
//!   the sheet re-pixelated after it (`pixelator`, node + the codixel core). A restarted worker
//!   resumes from the sources already stored. A job blocked by the daily limit goes back to the
//!   queue until 00:00 UTC; a job that fails (or a queued one that is cancelled) gets its credit
//!   back and its unfinished look deleted. Every change emits `gallery_job_updated`.
//! - Looks start `pending`; approving a look made for a knight (`assign_to_agent_id`) dresses that
//!   knight. Knights and visitors only wear approved looks (`guild.rs`).
//! - A look has 16 pose generations (the initial six included); past them a regeneration spends a
//!   credit, which adds another 16.

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use base64::Engine;
use chrono::{DateTime, Utc};
use hermes_domain::{
    AddGalleryCreditsRequest, AgentWithTelemetry, ApiError, CreateGalleryJobsRequest,
    CreateGalleryJobsResponse, GALLERY_CREDITS_ADD_MAX, GALLERY_FRAME_SIZE, GALLERY_JOB_MAX_COUNT,
    GALLERY_MAX_TAGS, GALLERY_PORTRAIT_SIZE, GALLERY_POSE_ALLOWANCE, GALLERY_SHEET_HEIGHT,
    GALLERY_SHEET_WIDTH, GALLERY_STYLE_NOTES_MAX_CHARS, GALLERY_TAG_MAX_CHARS,
    GAME_SHEET_MAX_BYTES, GalleryAsset, GalleryAssetDetail, GalleryAssetUser,
    GalleryCreditLogEntry, GalleryCreditReason, GalleryCredits, GalleryGenderChoice, GalleryJob,
    GalleryJobParams, GalleryJobProgress, GalleryJobStatus, GalleryKind, GalleryPixelParams,
    GalleryPose, GalleryReviewStatus, GallerySource, KnightArchetype, KnightGender,
    RegenerateGalleryPoseRequest, RepixelateGalleryRequest, RepixelateGalleryResponse,
    SetAgentLookRequest, SystemEvent, UpdateGalleryAssetRequest, VisitorLook, new_uuid_v7,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use crate::{
    gallery_ai::{
        ARCHETYPES, VISITOR_LOOKS, archetype_key, archetype_label, look_key, look_label,
        portrait_prompt, pose_prompt, reference_prompt,
    },
    game::{png_dimensions, validate_name},
    game_ai::{GenerateError, input_image},
    pixelator::{CharacterImages, PixelatedCharacter, PixelatorError},
    service::IntelligenceService,
};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// Steps of a character job: reference, portrait, six poses, assemble.
pub const GALLERY_JOB_STEPS: i32 = 9;

/// Timing of the gallery worker (tests shorten it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GalleryTuning {
    /// How often the worker looks at the queue when nothing wakes it.
    pub tick: Duration,
    /// Wait before retrying a failed image (times the attempt number).
    pub retry_delay: Duration,
    /// Tries per image before the job fails.
    pub image_attempts: u32,
}

impl Default for GalleryTuning {
    fn default() -> Self {
        Self {
            tick: Duration::from_secs(30),
            retry_delay: Duration::from_secs(15),
            image_attempts: 3,
        }
    }
}

// =============================================================================
// Errors
// =============================================================================

/// A gallery failure: an API error, or the image model's (429 daily limit, 502, 503).
#[derive(Debug, Clone, PartialEq)]
pub enum GalleryError {
    Api(ApiError),
    Generate(GenerateError),
}

impl From<ApiError> for GalleryError {
    fn from(e: ApiError) -> Self {
        Self::Api(e)
    }
}

impl From<sqlx::Error> for GalleryError {
    fn from(e: sqlx::Error) -> Self {
        Self::Api(e.into())
    }
}

impl GalleryError {
    pub fn status_code(&self) -> u16 {
        match self {
            Self::Api(e) => e.status_code(),
            Self::Generate(e) => e.status_code(),
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Api(e) => e.message().to_string(),
            Self::Generate(e) => e.message(),
        }
    }
}

impl std::fmt::Display for GalleryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

fn pixel_api_error(e: PixelatorError) -> ApiError {
    match e {
        PixelatorError::Rejected { .. } => ApiError::unprocessable(e.message()),
        _ => ApiError::internal(e.message()),
    }
}

// =============================================================================
// Built-in placeholders
// =============================================================================

/// A code-drawn placeholder look shipped with the app (packages/ui `KNIGHT_PLACEHOLDERS` /
/// `VISITOR_PLACEHOLDERS`, copied into `assets/guild/characters/`).
#[derive(Debug, Clone, Copy)]
pub struct BuiltinCharacter {
    pub key: &'static str,
    pub kind: GalleryKind,
    pub archetype: Option<KnightArchetype>,
    pub look: Option<VisitorLook>,
    pub gender: KnightGender,
    pub sheet: &'static [u8],
    pub portrait: &'static [u8],
}

macro_rules! builtin {
    ($key:literal, knight: $arch:ident, $gender:ident) => {
        BuiltinCharacter {
            key: $key,
            kind: GalleryKind::Knight,
            archetype: Some(KnightArchetype::$arch),
            look: None,
            gender: KnightGender::$gender,
            sheet: include_bytes!(concat!("../assets/guild/characters/", $key, ".png")),
            portrait: include_bytes!(concat!(
                "../assets/guild/characters/",
                $key,
                "-portrait.png"
            )),
        }
    };
    ($key:literal, visitor: $look:ident, $gender:ident) => {
        BuiltinCharacter {
            key: $key,
            kind: GalleryKind::Visitor,
            archetype: None,
            look: Some(VisitorLook::$look),
            gender: KnightGender::$gender,
            sheet: include_bytes!(concat!("../assets/guild/characters/", $key, ".png")),
            portrait: include_bytes!(concat!(
                "../assets/guild/characters/",
                $key,
                "-portrait.png"
            )),
        }
    };
}

pub const BUILTIN_CHARACTERS: [BuiltinCharacter; 18] = [
    builtin!("knight-paladin-male", knight: Paladin, Male),
    builtin!("knight-paladin-female", knight: Paladin, Female),
    builtin!("knight-vanguard-male", knight: Vanguard, Male),
    builtin!("knight-vanguard-female", knight: Vanguard, Female),
    builtin!("knight-lore-warden-male", knight: LoreWarden, Male),
    builtin!("knight-lore-warden-female", knight: LoreWarden, Female),
    builtin!("knight-inquisitor-male", knight: Inquisitor, Male),
    builtin!("knight-inquisitor-female", knight: Inquisitor, Female),
    builtin!("knight-artificer-male", knight: Artificer, Male),
    builtin!("knight-artificer-female", knight: Artificer, Female),
    builtin!("visitor-traveler-male", visitor: Traveler, Male),
    builtin!("visitor-traveler-female", visitor: Traveler, Female),
    builtin!("visitor-courier-male", visitor: Courier, Male),
    builtin!("visitor-courier-female", visitor: Courier, Female),
    builtin!("visitor-scribe-male", visitor: Scribe, Male),
    builtin!("visitor-scribe-female", visitor: Scribe, Female),
    builtin!("visitor-pilgrim-male", visitor: Pilgrim, Male),
    builtin!("visitor-pilgrim-female", visitor: Pilgrim, Female),
];

/// `knight-<archetype>-<gender>` (archetype in kebab case): the placeholder the hall draws for a
/// knight without an approved look, and the key of the matching built-in.
pub fn knight_placeholder_key(archetype: KnightArchetype, gender: KnightGender) -> String {
    format!(
        "knight-{}-{}",
        archetype_key(archetype).replace('_', "-"),
        gender.as_str()
    )
}

pub fn visitor_placeholder_key(look: VisitorLook, gender: KnightGender) -> String {
    format!("visitor-{}-{}", look_key(look), gender.as_str())
}

/// The animations of a character sheet (packages/ui `character-layout.json`).
pub fn character_animations() -> Value {
    json!({
        "idle": { "row": 0, "frames": 4, "fps": 5, "loop": true },
        "walk_se": { "row": 1, "frames": 6, "fps": 10, "loop": true },
        "walk_ne": { "row": 2, "frames": 6, "fps": 10, "loop": true },
        "work": { "row": 3, "frames": 4, "fps": 8, "loop": true },
        "kneel": { "row": 4, "frames": 2, "fps": 2, "loop": true },
        "sleep": { "row": 5, "frames": 2, "fps": 2, "loop": true },
        "slump": { "row": 6, "frames": 2, "fps": 2, "loop": true },
        "victory": { "row": 7, "frames": 4, "fps": 8, "loop": false },
    })
}

fn gender_word(g: KnightGender) -> &'static str {
    g.as_str()
}

fn default_name(
    kind: GalleryKind,
    archetype: Option<KnightArchetype>,
    look: Option<VisitorLook>,
    gender: KnightGender,
) -> String {
    let label = match kind {
        GalleryKind::Knight => archetype_label(archetype.unwrap_or(KnightArchetype::Paladin)),
        GalleryKind::Visitor => look_label(look.unwrap_or(VisitorLook::Traveler)),
    };
    format!("{label} ({})", gender_word(gender))
}

// =============================================================================
// Rows
// =============================================================================

/// What `game_assets.meta` holds for a character.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct CharacterMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    archetype: Option<KnightArchetype>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    look: Option<VisitorLook>,
    #[serde(default)]
    gender: KnightGender,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    style_notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    crest_color: Option<String>,
    #[serde(default)]
    pixelation: GalleryPixelParams,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    assign_to_agent_id: Option<Uuid>,
    /// `placeholder` or `ai`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    job_id: Option<Uuid>,
}

impl CharacterMeta {
    fn parse(value: &Value) -> Self {
        serde_json::from_value(value.clone()).unwrap_or_default()
    }

    fn job_params(&self, kind: GalleryKind) -> GalleryJobParams {
        GalleryJobParams {
            kind,
            archetype: self.archetype,
            look: self.look,
            gender: self.gender,
            requested_gender: match self.gender {
                KnightGender::Male => GalleryGenderChoice::Male,
                KnightGender::Female => GalleryGenderChoice::Female,
            },
            style_notes: self.style_notes.clone(),
            crest_color: self.crest_color.clone(),
            assign_to_agent_id: self.assign_to_agent_id,
            pixelation: self.pixelation,
        }
    }
}

/// Every character column but the PNG bytes.
macro_rules! character_columns {
    () => {
        "id, kind, key, name, built_in, placeholder, review_status, meta, tags, frame_width, \
         frame_height, sheet_width, sheet_height, pose_generations_used, pose_allowance, \
         portrait_png IS NOT NULL AS has_portrait, created_at, updated_at"
    };
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct CharacterRow {
    id: Uuid,
    kind: GalleryKind,
    key: Option<String>,
    name: String,
    built_in: bool,
    placeholder: bool,
    review_status: GalleryReviewStatus,
    meta: Value,
    tags: Vec<String>,
    frame_width: i32,
    frame_height: i32,
    sheet_width: i32,
    sheet_height: i32,
    pose_generations_used: i32,
    pose_allowance: i32,
    has_portrait: bool,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

pub fn sheet_url(id: Uuid, updated_at: DateTime<Utc>) -> String {
    format!(
        "/api/game/assets/{id}/sheet.png?v={}",
        updated_at.timestamp_millis()
    )
}

pub fn portrait_url(id: Uuid, updated_at: DateTime<Utc>) -> String {
    format!(
        "/api/gallery/{id}/portrait.png?v={}",
        updated_at.timestamp_millis()
    )
}

fn source_url(id: Uuid, role: &str, created_at: DateTime<Utc>) -> String {
    format!(
        "/api/gallery/{id}/sources/{role}.png?v={}",
        created_at.timestamp_millis()
    )
}

impl CharacterRow {
    fn into_asset(self, used_by: Vec<GalleryAssetUser>, job: Option<(Uuid, bool)>) -> GalleryAsset {
        let meta = CharacterMeta::parse(&self.meta);
        GalleryAsset {
            sheet_url: sheet_url(self.id, self.updated_at),
            portrait_url: self
                .has_portrait
                .then(|| portrait_url(self.id, self.updated_at)),
            id: self.id,
            kind: self.kind,
            key: self.key,
            name: self.name,
            tags: self.tags,
            status: self.review_status,
            built_in: self.built_in,
            placeholder: self.placeholder,
            origin: meta.origin.clone().unwrap_or_else(|| {
                if self.placeholder {
                    "placeholder".to_string()
                } else {
                    "ai".to_string()
                }
            }),
            archetype: meta.archetype,
            look: meta.look,
            gender: meta.gender,
            style_notes: meta.style_notes,
            crest_color: meta.crest_color,
            frame_width: self.frame_width,
            frame_height: self.frame_height,
            sheet_width: self.sheet_width,
            sheet_height: self.sheet_height,
            pose_generations_used: self.pose_generations_used,
            pose_allowance: self.pose_allowance,
            poses_left: (self.pose_allowance - self.pose_generations_used).max(0),
            used_by,
            generating: job.is_some_and(|(_, active)| active),
            job_id: job.map(|(id, _)| id).or(meta.job_id),
            pixelation: meta.pixelation,
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }
}

/// A knight wearing looks: id, slug, name, sprite look, portrait look.
type AgentLookRow = (Uuid, String, String, Option<Uuid>, Option<Uuid>);

#[derive(Debug, Clone, sqlx::FromRow)]
struct JobRow {
    id: Uuid,
    params: Json<GalleryJobParams>,
    status: GalleryJobStatus,
    progress: Json<GalleryJobProgress>,
    asset_id: Option<Uuid>,
    error: Option<String>,
    attempts: i32,
    next_attempt_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
}

impl From<JobRow> for GalleryJob {
    fn from(r: JobRow) -> Self {
        GalleryJob {
            id: r.id,
            params: r.params.0,
            status: r.status,
            progress: r.progress.0,
            asset_id: r.asset_id,
            error: r.error,
            attempts: r.attempts,
            next_attempt_at: r.next_attempt_at,
            created_at: r.created_at,
            updated_at: r.updated_at,
            started_at: r.started_at,
            finished_at: r.finished_at,
        }
    }
}

/// One step of a character job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Step {
    Reference,
    Portrait,
    Pose(GalleryPose),
    Assemble,
}

impl Step {
    fn all() -> Vec<Step> {
        let mut steps = vec![Step::Reference, Step::Portrait];
        steps.extend(GalleryPose::ALL.map(Step::Pose));
        steps.push(Step::Assemble);
        steps
    }

    fn name(self) -> String {
        match self {
            Step::Reference => "reference".to_string(),
            Step::Portrait => "portrait".to_string(),
            Step::Pose(p) => p.source_role(),
            Step::Assemble => "assemble".to_string(),
        }
    }
}

/// What a regeneration redraws: the portrait bust or one pose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegenerateTarget {
    Portrait,
    Pose(GalleryPose),
}

impl RegenerateTarget {
    /// `portrait` or a pose name (`walk_se`, `walk_ne`, `work`, `kneel`, `sleep`, `victory`).
    pub fn parse(raw: &str) -> Option<Self> {
        if raw.trim().eq_ignore_ascii_case("portrait") {
            return Some(Self::Portrait);
        }
        GalleryPose::parse(raw).map(Self::Pose)
    }

    fn role(self) -> String {
        match self {
            Self::Portrait => "portrait".to_string(),
            Self::Pose(p) => p.source_role(),
        }
    }
}

/// Filters of `GET /api/gallery`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GalleryFilter {
    pub kind: Option<GalleryKind>,
    pub status: Option<GalleryReviewStatus>,
    pub archetype: Option<KnightArchetype>,
    pub look: Option<VisitorLook>,
    pub gender: Option<KnightGender>,
}

/// An approved look's URLs, for the guild hall.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LookUrls {
    pub id: Uuid,
    pub kind: GalleryKind,
    pub status: GalleryReviewStatus,
    /// A code-drawn built-in placeholder.
    pub built_in: bool,
    pub look: Option<VisitorLook>,
    pub gender: KnightGender,
    pub sheet_url: String,
    pub portrait_url: Option<String>,
}

/// The visitor look for a session: among `choices` (approved visitor looks, oldest first), those
/// of the visitor's look and gender, else of its look, else all; then the `seed`-th.
pub fn pick_visitor_look(
    choices: &[LookUrls],
    look: VisitorLook,
    gender: KnightGender,
    seed: u32,
) -> Option<&LookUrls> {
    let exact: Vec<&LookUrls> = choices
        .iter()
        .filter(|c| c.look == Some(look) && c.gender == gender)
        .collect();
    let same_look: Vec<&LookUrls> = choices.iter().filter(|c| c.look == Some(look)).collect();
    let pool = if !exact.is_empty() {
        exact
    } else if !same_look.is_empty() {
        same_look
    } else {
        choices.iter().collect()
    };
    if pool.is_empty() {
        return None;
    }
    Some(pool[seed as usize % pool.len()])
}

/// Tags trimmed, lower-cased, inner blanks collapsed, deduplicated; at most 12 of 1-32 chars.
pub fn normalize_tags(tags: &[String]) -> Result<Vec<String>, ApiError> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let clean = tag
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if clean.is_empty() {
            continue;
        }
        if clean.chars().count() > GALLERY_TAG_MAX_CHARS {
            return Err(ApiError::bad_request(format!(
                "tag '{clean}' is longer than {GALLERY_TAG_MAX_CHARS} characters"
            )));
        }
        if !out.contains(&clean) {
            out.push(clean);
        }
    }
    if out.len() > GALLERY_MAX_TAGS {
        return Err(ApiError::bad_request(format!(
            "at most {GALLERY_MAX_TAGS} tags, got {}",
            out.len()
        )));
    }
    Ok(out)
}

fn clean_notes(raw: Option<&str>, field: &str) -> Result<Option<String>, ApiError> {
    let Some(text) = raw.map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    let chars = text.chars().count();
    if chars > GALLERY_STYLE_NOTES_MAX_CHARS {
        return Err(ApiError::bad_request(format!(
            "{field} is {chars} characters; the limit is {GALLERY_STYLE_NOTES_MAX_CHARS}"
        )));
    }
    Ok(Some(text.to_string()))
}

/// `#RRGGBB` (upper-cased), or a 400.
fn clean_crest(raw: Option<&str>) -> Result<Option<String>, ApiError> {
    let Some(text) = raw.map(str::trim).filter(|t| !t.is_empty()) else {
        return Ok(None);
    };
    let ok = text.len() == 7
        && text.starts_with('#')
        && text[1..].chars().all(|c| c.is_ascii_hexdigit());
    if !ok {
        return Err(ApiError::bad_request(format!(
            "crest_color must be #RRGGBB, got '{text}'"
        )));
    }
    Ok(Some(text.to_ascii_uppercase()))
}

fn next_utc_day() -> DateTime<Utc> {
    (Utc::now().date_naive() + chrono::Days::new(1))
        .and_hms_opt(0, 1, 0)
        .map(|t| t.and_utc())
        .unwrap_or_else(|| Utc::now() + chrono::Duration::hours(1))
}

fn data_url(png: &[u8]) -> String {
    format!("data:image/png;base64,{}", B64.encode(png))
}

fn not_found(id: Uuid) -> ApiError {
    ApiError::not_found(format!("Gallery look '{id}' not found"))
}

/// A tiny RGBA PNG encoder (filter 0, stored deflate blocks): for tests and mock image providers.
pub fn rgba_png(width: u32, height: u32, px: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &byte in data {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }
    fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
        out.extend((data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend(kind);
        out.extend(data);
        let crc = crc32(&out[start..]);
        out.extend(crc.to_be_bytes());
    }
    let mut raw = Vec::with_capacity((width as usize * 4 + 1) * height as usize);
    for y in 0..height {
        raw.push(0);
        for x in 0..width {
            raw.extend(px(x, y));
        }
    }
    let mut z = vec![0x78, 0x01];
    let blocks: Vec<&[u8]> = raw.chunks(65_535).collect();
    for (i, block) in blocks.iter().enumerate() {
        z.push(u8::from(i + 1 == blocks.len()));
        let len = block.len() as u16;
        z.extend(len.to_le_bytes());
        z.extend((!len).to_le_bytes());
        z.extend(*block);
    }
    let (mut a, mut b) = (1u32, 0u32);
    for &x in &raw {
        a = (a + u32::from(x)) % 65_521;
        b = (b + a) % 65_521;
    }
    z.extend(((b << 16) | a).to_be_bytes());
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut ihdr = width.to_be_bytes().to_vec();
    ihdr.extend(height.to_be_bytes());
    ihdr.extend([8, 6, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &z);
    chunk(&mut out, b"IEND", &[]);
    out
}

#[cfg(test)]
pub(crate) fn test_png(w: u32, h: u32, px: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
    rgba_png(w, h, px)
}

/// Adds `delta` credits (negative: takes them, refused below zero) and logs it. Returns the new
/// balance, or `None` when there weren't enough credits.
async fn change_credits(
    tx: &mut Transaction<'_, Postgres>,
    delta: i32,
    reason: GalleryCreditReason,
    asset_id: Option<Uuid>,
    job_id: Option<Uuid>,
    note: Option<&str>,
) -> Result<Option<i32>, ApiError> {
    sqlx::query(
        "INSERT INTO gallery_credits (id, balance) VALUES (1, 0) ON CONFLICT (id) DO NOTHING",
    )
    .execute(&mut **tx)
    .await?;
    let balance: Option<i32> = sqlx::query_scalar(
        "UPDATE gallery_credits SET balance = balance + $1, updated_at = NOW() \
         WHERE id = 1 AND balance + $1 >= 0 RETURNING balance",
    )
    .bind(delta)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(balance) = balance else {
        return Ok(None);
    };
    sqlx::query(
        "INSERT INTO gallery_credit_log (id, delta, balance_after, reason, asset_id, job_id, note) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(new_uuid_v7())
    .bind(delta)
    .bind(balance)
    .bind(reason)
    .bind(asset_id)
    .bind(job_id)
    .bind(note)
    .execute(&mut **tx)
    .await?;
    Ok(Some(balance))
}

/// What happened to one image of a job.
enum ImageOutcome {
    Stored,
    /// Back in the queue (daily limit) or failed: the job is no longer running here.
    Stopped,
}

/// Why pixelating after a new image failed.
enum StepPixelError {
    /// The new image can't be cut out / read: generate it again.
    Image(String),
    /// The pixelator itself is broken.
    Fatal(String),
}

impl IntelligenceService {
    // =========================================================================
    // Seeding
    // =========================================================================

    /// Inserts each built-in placeholder look whose key is missing (approved, never overwritten).
    /// Returns how many rows were inserted.
    pub async fn seed_builtin_gallery_assets(&self) -> Result<u64, ApiError> {
        let mut inserted = 0;
        let mut invalid = Vec::new();
        for c in BUILTIN_CHARACTERS {
            let sheet_ok = png_dimensions(c.sheet).ok()
                == Some((GALLERY_SHEET_WIDTH as u32, GALLERY_SHEET_HEIGHT as u32));
            let portrait_ok = png_dimensions(c.portrait).ok()
                == Some((GALLERY_PORTRAIT_SIZE as u32, GALLERY_PORTRAIT_SIZE as u32));
            if !sheet_ok || !portrait_ok || c.sheet.len() > GAME_SHEET_MAX_BYTES {
                invalid.push(c.key);
                continue;
            }
            let meta = CharacterMeta {
                archetype: c.archetype,
                look: c.look,
                gender: c.gender,
                origin: Some("placeholder".to_string()),
                ..Default::default()
            };
            let res = sqlx::query(
                "INSERT INTO game_assets (id, kind, key, name, built_in, placeholder, enabled, \
                 energy, tier, frame_width, frame_height, animations, sheet_png, sheet_width, \
                 sheet_height, portrait_png, review_status, meta, tags, pose_generations_used, \
                 pose_allowance) \
                 VALUES ($1, $2, $3, $4, TRUE, TRUE, TRUE, 'any', 'normal', $5, $5, $6, $7, $8, $9, \
                 $10, 'approved', $11, '{}', 0, 0) \
                 ON CONFLICT (key) DO NOTHING",
            )
            .bind(new_uuid_v7())
            .bind(c.kind)
            .bind(c.key)
            .bind(default_name(c.kind, c.archetype, c.look, c.gender))
            .bind(GALLERY_FRAME_SIZE)
            .bind(character_animations())
            .bind(c.sheet)
            .bind(GALLERY_SHEET_WIDTH)
            .bind(GALLERY_SHEET_HEIGHT)
            .bind(c.portrait)
            .bind(Json(&meta))
            .execute(&self.pool)
            .await?;
            inserted += res.rows_affected();
        }
        if !invalid.is_empty() {
            return Err(ApiError::internal(format!(
                "built-in character looks failed validation: {}",
                invalid.join(", ")
            )));
        }
        Ok(inserted)
    }

    // =========================================================================
    // Looks
    // =========================================================================

    async fn character_row(&self, id: Uuid) -> Result<CharacterRow, ApiError> {
        sqlx::query_as::<_, CharacterRow>(concat!(
            "SELECT ",
            character_columns!(),
            " FROM game_assets WHERE id = $1 AND kind IN ('knight', 'visitor')"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| not_found(id))
    }

    /// Adds who wears each look and its latest job.
    async fn decorate(&self, rows: Vec<CharacterRow>) -> Result<Vec<GalleryAsset>, ApiError> {
        let ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
        let mut users: HashMap<Uuid, Vec<GalleryAssetUser>> = HashMap::new();
        let mut jobs: HashMap<Uuid, (Uuid, bool)> = HashMap::new();
        if !ids.is_empty() {
            let agents: Vec<AgentLookRow> = sqlx::query_as(
                "SELECT id, slug, name, sprite_asset_id, portrait_asset_id FROM agents \
                 WHERE sprite_asset_id = ANY($1) OR portrait_asset_id = ANY($1) \
                 ORDER BY created_at, slug",
            )
            .bind(&ids)
            .fetch_all(&self.pool)
            .await?;
            for (id, slug, name, sprite, portrait) in agents {
                let user = GalleryAssetUser { id, slug, name };
                let mut targets = vec![sprite, portrait];
                targets.dedup();
                for asset in targets.into_iter().flatten() {
                    users.entry(asset).or_default().push(user.clone());
                }
            }
            let latest: Vec<(Uuid, Uuid, bool)> = sqlx::query_as(
                "SELECT DISTINCT ON (asset_id) asset_id, id, status IN ('queued', 'running') \
                 FROM gallery_jobs WHERE asset_id = ANY($1) \
                 ORDER BY asset_id, (status IN ('queued', 'running')) DESC, created_at DESC",
            )
            .bind(&ids)
            .fetch_all(&self.pool)
            .await?;
            for (asset, job, active) in latest {
                jobs.insert(asset, (job, active));
            }
        }
        Ok(rows
            .into_iter()
            .map(|r| {
                let id = r.id;
                r.into_asset(
                    users.remove(&id).unwrap_or_default(),
                    jobs.get(&id).copied(),
                )
            })
            .collect())
    }

    /// `GET /api/gallery`: AI looks first (newest first), then the built-ins.
    pub async fn list_gallery_assets(
        &self,
        filter: GalleryFilter,
    ) -> Result<Vec<GalleryAsset>, ApiError> {
        let rows = sqlx::query_as::<_, CharacterRow>(concat!(
            "SELECT ",
            character_columns!(),
            " FROM game_assets WHERE kind IN ('knight', 'visitor') \
             AND ($1::text IS NULL OR kind = $1) \
             AND ($2::text IS NULL OR review_status = $2) \
             AND ($3::text IS NULL OR meta->>'archetype' = $3) \
             AND ($4::text IS NULL OR meta->>'look' = $4) \
             AND ($5::text IS NULL OR meta->>'gender' = $5) \
             ORDER BY built_in, created_at DESC, id"
        ))
        .bind(filter.kind.map(GalleryKind::as_str))
        .bind(filter.status.map(GalleryReviewStatus::as_str))
        .bind(filter.archetype.map(archetype_key))
        .bind(filter.look.map(look_key))
        .bind(filter.gender.map(KnightGender::as_str))
        .fetch_all(&self.pool)
        .await?;
        self.decorate(rows).await
    }

    /// `GET /api/gallery/{id}`: the look and its raw AI images.
    pub async fn get_gallery_asset(&self, id: Uuid) -> Result<GalleryAssetDetail, ApiError> {
        let row = self.character_row(id).await?;
        let asset = self
            .decorate(vec![row])
            .await?
            .pop()
            .ok_or_else(|| not_found(id))?;
        let sources: Vec<(String, String, i64, DateTime<Utc>)> = sqlx::query_as(
            "SELECT role, mime, octet_length(png)::bigint, created_at FROM game_asset_sources \
             WHERE asset_id = $1 \
             ORDER BY CASE role WHEN 'reference' THEN 0 WHEN 'portrait' THEN 1 ELSE 2 END, role",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?;
        Ok(GalleryAssetDetail {
            asset,
            sources: sources
                .into_iter()
                .map(|(role, mime, bytes, created_at)| GallerySource {
                    url: source_url(id, &role, created_at),
                    role,
                    mime,
                    bytes,
                    created_at,
                })
                .collect(),
        })
    }

    /// The portrait PNG and its `updated_at` (for the ETag).
    pub async fn gallery_portrait(&self, id: Uuid) -> Result<(Vec<u8>, DateTime<Utc>), ApiError> {
        let row: Option<(Option<Vec<u8>>, DateTime<Utc>)> = sqlx::query_as(
            "SELECT portrait_png, updated_at FROM game_assets \
             WHERE id = $1 AND kind IN ('knight', 'visitor')",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        match row {
            None => Err(not_found(id)),
            Some((None, _)) => Err(ApiError::not_found(format!(
                "Gallery look '{id}' has no portrait yet"
            ))),
            Some((Some(png), at)) => Ok((png, at)),
        }
    }

    /// A raw AI image: its bytes, MIME type and `created_at`.
    pub async fn gallery_source(
        &self,
        id: Uuid,
        role: &str,
    ) -> Result<(Vec<u8>, String, DateTime<Utc>), ApiError> {
        sqlx::query_as(
            "SELECT png, mime, created_at FROM game_asset_sources WHERE asset_id = $1 AND role = $2",
        )
        .bind(id)
        .bind(role)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| ApiError::not_found(format!("Gallery look '{id}' has no '{role}' image")))
    }

    /// Whether a queued / running job is drawing the look.
    async fn gallery_asset_generating(&self, id: Uuid) -> Result<bool, ApiError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM gallery_jobs WHERE asset_id = $1 \
             AND status IN ('queued', 'running'))",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await?)
    }

    async fn refuse_while_generating(&self, id: Uuid) -> Result<(), ApiError> {
        if self.gallery_asset_generating(id).await? {
            return Err(ApiError::conflict(
                "this look is still being generated: wait for its job to finish",
            ));
        }
        Ok(())
    }

    /// `PATCH /api/gallery/{id}`: name and / or tags.
    pub async fn update_gallery_asset(
        &self,
        id: Uuid,
        req: UpdateGalleryAssetRequest,
    ) -> Result<GalleryAssetDetail, ApiError> {
        let name = req.name.as_deref().map(validate_name).transpose()?;
        let tags = req.tags.as_deref().map(normalize_tags).transpose()?;
        self.character_row(id).await?;
        sqlx::query(
            "UPDATE game_assets SET name = COALESCE($2, name), tags = COALESCE($3, tags), \
             updated_at = NOW() WHERE id = $1",
        )
        .bind(id)
        .bind(name)
        .bind(tags)
        .execute(&self.pool)
        .await?;
        self.get_gallery_asset(id).await
    }

    /// `POST /api/gallery/{id}/approve | reject | retire`. Approving a look made for a knight
    /// (`assign_to_agent_id`) dresses that knight in it.
    pub async fn set_gallery_review_status(
        &self,
        id: Uuid,
        status: GalleryReviewStatus,
    ) -> Result<GalleryAssetDetail, ApiError> {
        let row = self.character_row(id).await?;
        self.refuse_while_generating(id).await?;
        let meta = CharacterMeta::parse(&row.meta);
        let mut tx = self.pool.begin().await?;
        sqlx::query("UPDATE game_assets SET review_status = $2, updated_at = NOW() WHERE id = $1")
            .bind(id)
            .bind(status)
            .execute(&mut *tx)
            .await?;
        if status == GalleryReviewStatus::Approved
            && row.kind == GalleryKind::Knight
            && let Some(agent_id) = meta.assign_to_agent_id
        {
            sqlx::query(
                "UPDATE agents SET sprite_asset_id = $1, portrait_asset_id = $1, \
                 version = version + 1, updated_at = NOW() WHERE id = $2",
            )
            .bind(id)
            .bind(agent_id)
            .execute(&mut *tx)
            .await?;
            sqlx::query("UPDATE game_assets SET meta = meta - 'assign_to_agent_id' WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.get_gallery_asset(id).await
    }

    /// `DELETE /api/gallery/{id}`: an AI look nobody wears and no job is drawing.
    pub async fn delete_gallery_asset(&self, id: Uuid) -> Result<(), ApiError> {
        let row = self.character_row(id).await?;
        if row.built_in {
            return Err(ApiError::conflict(format!(
                "'{}' is a built-in placeholder and can't be deleted: retire it instead",
                row.name
            )));
        }
        self.refuse_while_generating(id).await?;
        let asset = self
            .decorate(vec![row])
            .await?
            .pop()
            .ok_or_else(|| not_found(id))?;
        if !asset.used_by.is_empty() {
            let names: Vec<&str> = asset.used_by.iter().map(|u| u.name.as_str()).collect();
            return Err(ApiError::conflict(format!(
                "'{}' is worn by {}: give them another look first",
                asset.name,
                names.join(", ")
            )));
        }
        let res = sqlx::query(
            "DELETE FROM game_assets WHERE id = $1 AND NOT built_in AND kind IN ('knight', 'visitor')",
        )
        .bind(id)
        .execute(&self.pool)
        .await?;
        if res.rows_affected() == 0 {
            return Err(not_found(id));
        }
        Ok(())
    }

    /// `POST /api/agents/{id}/look`: dresses a knight in an approved knight look (`null`: back to
    /// its placeholder).
    pub async fn set_agent_look(
        &self,
        agent_id: Uuid,
        req: SetAgentLookRequest,
    ) -> Result<AgentWithTelemetry, ApiError> {
        self.get_agent(agent_id).await?;
        if let Some(asset_id) = req.asset_id {
            let row = self.character_row(asset_id).await?;
            if row.kind != GalleryKind::Knight {
                return Err(ApiError::bad_request(format!(
                    "'{}' is a visitor look; knights wear knight looks",
                    row.name
                )));
            }
            if row.review_status != GalleryReviewStatus::Approved {
                return Err(ApiError::conflict(format!(
                    "'{}' is {}: only approved looks can be worn",
                    row.name,
                    row.review_status.as_str()
                )));
            }
        }
        sqlx::query(
            "UPDATE agents SET sprite_asset_id = $2, portrait_asset_id = $2, \
             version = version + 1, updated_at = NOW() WHERE id = $1",
        )
        .bind(agent_id)
        .bind(req.asset_id)
        .execute(&self.pool)
        .await?;
        self.get_agent(agent_id).await
    }

    // =========================================================================
    // Guild helpers
    // =========================================================================

    /// The looks among `ids` (any status), for the hall's knights.
    pub async fn gallery_look_urls(
        &self,
        ids: &[Uuid],
    ) -> Result<HashMap<Uuid, LookUrls>, ApiError> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let rows = sqlx::query_as::<_, CharacterRow>(concat!(
            "SELECT ",
            character_columns!(),
            " FROM game_assets WHERE id = ANY($1) AND kind IN ('knight', 'visitor')"
        ))
        .bind(ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|r| (r.id, look_urls(&r))).collect())
    }

    /// Approved visitor looks, oldest first (the order `pick_visitor_look` indexes).
    pub async fn approved_visitor_looks(&self) -> Result<Vec<LookUrls>, ApiError> {
        let rows = sqlx::query_as::<_, CharacterRow>(concat!(
            "SELECT ",
            character_columns!(),
            " FROM game_assets WHERE kind = 'visitor' AND review_status = 'approved' \
             ORDER BY created_at, id"
        ))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.iter().map(look_urls).collect())
    }

    // =========================================================================
    // Credits
    // =========================================================================

    /// `GET /api/gallery/credits`.
    pub async fn gallery_credits(&self) -> Result<GalleryCredits, ApiError> {
        let balance: Option<i32> =
            sqlx::query_scalar("SELECT balance FROM gallery_credits WHERE id = 1")
                .fetch_optional(&self.pool)
                .await?;
        let log = sqlx::query_as::<_, GalleryCreditLogEntry>(
            "SELECT id, delta, balance_after, reason, asset_id, job_id, note, at \
             FROM gallery_credit_log ORDER BY at DESC, id DESC LIMIT 100",
        )
        .fetch_all(&self.pool)
        .await?;
        let generator = self.monster_gen.config();
        Ok(GalleryCredits {
            balance: balance.unwrap_or(0),
            log,
            poses_per_credit: GALLERY_POSE_ALLOWANCE,
            generator_configured: generator.is_configured(),
            daily_limit: generator.daily_limit,
            generations_left_today: self.monster_gen.remaining_today(),
        })
    }

    /// `POST /api/gallery/credits {add}`.
    pub async fn add_gallery_credits(
        &self,
        req: AddGalleryCreditsRequest,
    ) -> Result<GalleryCredits, ApiError> {
        if !(1..=GALLERY_CREDITS_ADD_MAX).contains(&req.add) {
            return Err(ApiError::bad_request(format!(
                "add must be 1 to {GALLERY_CREDITS_ADD_MAX}, got {}",
                req.add
            )));
        }
        let mut tx = self.pool.begin().await?;
        change_credits(
            &mut tx,
            req.add,
            GalleryCreditReason::Added,
            None,
            None,
            None,
        )
        .await?;
        tx.commit().await?;
        self.gallery_credits().await
    }

    // =========================================================================
    // Jobs
    // =========================================================================

    /// `POST /api/gallery/jobs`: one job (and one credit) per character. 402 when the credits
    /// are short, 503 when the image model isn't configured.
    pub async fn create_gallery_jobs(
        &self,
        req: CreateGalleryJobsRequest,
    ) -> Result<CreateGalleryJobsResponse, GalleryError> {
        let count = req.count.unwrap_or(1);
        if !(1..=GALLERY_JOB_MAX_COUNT).contains(&count) {
            return Err(ApiError::bad_request(format!(
                "count must be 1 to {GALLERY_JOB_MAX_COUNT}, got {count}"
            ))
            .into());
        }
        match req.kind {
            GalleryKind::Knight if req.look.is_some() => {
                return Err(ApiError::bad_request(
                    "look is for visitors; knights take an archetype",
                )
                .into());
            }
            GalleryKind::Visitor if req.archetype.is_some() => {
                return Err(ApiError::bad_request(
                    "archetype is for knights; visitors take a look",
                )
                .into());
            }
            GalleryKind::Visitor if req.assign_to_agent_id.is_some() => {
                return Err(
                    ApiError::bad_request("only knight looks can be assigned to a knight").into(),
                );
            }
            _ => {}
        }
        let style_notes = clean_notes(req.style_notes.as_deref(), "style_notes")?;
        let mut crest_color = clean_crest(req.crest_color.as_deref())?;
        let pixelation =
            GalleryPixelParams::default().merged(&req.pixelation.clone().unwrap_or_default());
        let mut archetype = req.archetype;
        let mut gender_choice = req.gender;
        if let Some(agent_id) = req.assign_to_agent_id {
            let agent = self.get_agent(agent_id).await?.agent;
            archetype = archetype.or(Some(agent.knight_archetype));
            gender_choice = gender_choice.or(Some(match agent.gender {
                KnightGender::Male => GalleryGenderChoice::Male,
                KnightGender::Female => GalleryGenderChoice::Female,
            }));
            if crest_color.is_none() {
                crest_color = clean_crest(Some(&agent.crest_color)).ok().flatten();
            }
        }
        let requested_gender = gender_choice.unwrap_or_default();
        if !self.monster_gen.config().is_configured() {
            return Err(GalleryError::Generate(GenerateError::NotConfigured));
        }

        let ids: Vec<Uuid> = (0..count).map(|_| new_uuid_v7()).collect();
        // A varying start, so single "mixed" / unspecified requests don't always draw the same.
        let start = ids[0].as_bytes()[15] as usize;
        let mut tx = self.pool.begin().await?;
        let mut created = Vec::with_capacity(ids.len());
        for (i, id) in ids.iter().enumerate() {
            let gender = match requested_gender {
                GalleryGenderChoice::Male => KnightGender::Male,
                GalleryGenderChoice::Female => KnightGender::Female,
                GalleryGenderChoice::Mixed => {
                    if (start + i).is_multiple_of(2) {
                        KnightGender::Female
                    } else {
                        KnightGender::Male
                    }
                }
            };
            let params = GalleryJobParams {
                kind: req.kind,
                archetype: match req.kind {
                    GalleryKind::Knight => {
                        Some(archetype.unwrap_or(ARCHETYPES[(start + i) % ARCHETYPES.len()]))
                    }
                    GalleryKind::Visitor => None,
                },
                look: match req.kind {
                    GalleryKind::Visitor => Some(
                        req.look
                            .unwrap_or(VISITOR_LOOKS[(start + i) % VISITOR_LOOKS.len()]),
                    ),
                    GalleryKind::Knight => None,
                },
                gender,
                requested_gender,
                style_notes: style_notes.clone(),
                crest_color: crest_color.clone(),
                assign_to_agent_id: req.assign_to_agent_id,
                pixelation,
            };
            let row = sqlx::query_as::<_, JobRow>(
                "INSERT INTO gallery_jobs (id, params, status, progress) \
                 VALUES ($1, $2, 'queued', $3) RETURNING *",
            )
            .bind(id)
            .bind(Json(&params))
            .bind(Json(GalleryJobProgress {
                step: "queued".to_string(),
                done: 0,
                total: GALLERY_JOB_STEPS,
            }))
            .fetch_one(&mut *tx)
            .await?;
            created.push(GalleryJob::from(row));
        }
        let mut balance = 0;
        for id in &ids {
            match change_credits(
                &mut tx,
                -1,
                GalleryCreditReason::JobReserved,
                None,
                Some(*id),
                None,
            )
            .await?
            {
                Some(left) => balance = left,
                None => {
                    tx.rollback().await?;
                    let have: i32 = sqlx::query_scalar(
                        "SELECT COALESCE((SELECT balance FROM gallery_credits WHERE id = 1), 0)",
                    )
                    .fetch_one(&self.pool)
                    .await?;
                    return Err(ApiError::insufficient_credits(format!(
                        "not enough credits: {count} needed (1 per character), {have} left"
                    ))
                    .into());
                }
            }
        }
        tx.commit().await?;
        for job in &created {
            self.emit_gallery_job(job);
        }
        self.gallery_notify.notify_one();
        Ok(CreateGalleryJobsResponse {
            jobs: created,
            balance,
        })
    }

    /// `GET /api/gallery/jobs`: open jobs first, then the newest (at most 100).
    pub async fn list_gallery_jobs(
        &self,
        status: Option<GalleryJobStatus>,
    ) -> Result<Vec<GalleryJob>, ApiError> {
        let rows = sqlx::query_as::<_, JobRow>(
            "SELECT * FROM gallery_jobs WHERE ($1::text IS NULL OR status = $1) \
             ORDER BY (status IN ('queued', 'running')) DESC, created_at DESC LIMIT 100",
        )
        .bind(status.map(GalleryJobStatus::as_str))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(GalleryJob::from).collect())
    }

    pub async fn get_gallery_job(&self, id: Uuid) -> Result<GalleryJob, ApiError> {
        sqlx::query_as::<_, JobRow>("SELECT * FROM gallery_jobs WHERE id = $1")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(GalleryJob::from)
            .ok_or_else(|| ApiError::not_found(format!("Gallery job '{id}' not found")))
    }

    /// `DELETE /api/gallery/jobs/{id}`: cancels a queued job (its credit comes back, an unfinished
    /// look of it is deleted). A running or finished job answers 409.
    pub async fn cancel_gallery_job(&self, id: Uuid) -> Result<GalleryJob, ApiError> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query_as::<_, JobRow>(
            "UPDATE gallery_jobs SET status = 'cancelled', finished_at = NOW(), updated_at = NOW(), \
             next_attempt_at = NULL, \
             progress = jsonb_set(progress, '{step}', '\"cancelled\"') \
             WHERE id = $1 AND status = 'queued' RETURNING *",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else {
            drop(tx);
            let job = self.get_gallery_job(id).await?;
            return Err(ApiError::conflict(format!(
                "only queued jobs can be cancelled; this one is {}",
                job.status.as_str()
            )));
        };
        change_credits(
            &mut tx,
            1,
            GalleryCreditReason::JobRefund,
            None,
            Some(id),
            Some("cancelled"),
        )
        .await?;
        if let Some(asset_id) = row.asset_id {
            sqlx::query("DELETE FROM game_assets WHERE id = $1 AND NOT built_in AND kind IN ('knight', 'visitor')")
                .bind(asset_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        let job = self.get_gallery_job(id).await?;
        self.emit_gallery_job(&job);
        Ok(job)
    }

    fn emit_gallery_job(&self, job: &GalleryJob) {
        self.emit_event(SystemEvent::GalleryJobUpdated {
            job_id: job.id,
            status: job.status.as_str().to_string(),
            progress: job.progress.clone(),
            asset_id: job.asset_id,
            error: job.error.clone(),
            timestamp: Utc::now(),
        });
    }

    async fn emit_gallery_job_by_id(&self, id: Uuid) -> Result<(), ApiError> {
        let job = self.get_gallery_job(id).await?;
        self.emit_gallery_job(&job);
        Ok(())
    }

    // =========================================================================
    // Worker
    // =========================================================================

    /// The gallery worker: one job at a time, woken by new jobs and every `tick`.
    pub fn spawn_gallery_worker(&self) -> tokio::task::JoinHandle<()> {
        let svc = self.clone();
        tokio::spawn(async move {
            loop {
                match svc.run_next_gallery_job().await {
                    Ok(Some(_)) => continue,
                    Ok(None) => {}
                    Err(e) => tracing::warn!("gallery worker: {e}"),
                }
                tokio::select! {
                    _ = svc.gallery_notify.notified() => {}
                    _ = tokio::time::sleep(svc.gallery_tuning.tick) => {}
                }
            }
        })
    }

    /// Runs one job to its end (done, failed, or back in the queue for the daily limit): a job
    /// left running by a restart first, else the oldest due queued job. `None` when there is
    /// nothing to do.
    pub async fn run_next_gallery_job(&self) -> Result<Option<Uuid>, ApiError> {
        let running = sqlx::query_as::<_, JobRow>(
            "SELECT * FROM gallery_jobs WHERE status = 'running' \
             ORDER BY started_at NULLS FIRST, created_at LIMIT 1",
        )
        .fetch_optional(&self.pool)
        .await?;
        let job = match running {
            Some(job) => job,
            None => {
                let claimed = sqlx::query_as::<_, JobRow>(
                    "UPDATE gallery_jobs SET status = 'running', \
                     started_at = COALESCE(started_at, NOW()), next_attempt_at = NULL, error = NULL, \
                     updated_at = NOW() \
                     WHERE id = (SELECT id FROM gallery_jobs WHERE status = 'queued' \
                                 AND (next_attempt_at IS NULL OR next_attempt_at <= NOW()) \
                                 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) \
                     RETURNING *",
                )
                .fetch_optional(&self.pool)
                .await?;
                match claimed {
                    Some(job) => job,
                    None => return Ok(None),
                }
            }
        };
        let id = job.id;
        if let Err(e) = self.process_gallery_job(job).await {
            // Don't spin on a job that keeps erroring (a retry would draw its images again): fail
            // it now (refunded); if even that fails, the database is away and it resumes later.
            let _ = self
                .fail_gallery_job(id, &format!("internal error: {}", e.message()))
                .await;
            return Err(e);
        }
        let status: GalleryJobStatus =
            sqlx::query_scalar("SELECT status FROM gallery_jobs WHERE id = $1")
                .bind(id)
                .fetch_one(&self.pool)
                .await?;
        if status == GalleryJobStatus::Running {
            return Err(ApiError::internal(format!(
                "gallery job {id} is still running after its turn"
            )));
        }
        Ok(Some(id))
    }

    async fn set_job_progress(&self, id: Uuid, step: &str, done: i32) -> Result<(), ApiError> {
        sqlx::query("UPDATE gallery_jobs SET progress = $2, updated_at = NOW() WHERE id = $1")
            .bind(id)
            .bind(Json(GalleryJobProgress {
                step: step.to_string(),
                done,
                total: GALLERY_JOB_STEPS,
            }))
            .execute(&self.pool)
            .await?;
        self.emit_gallery_job_by_id(id).await
    }

    /// Marks a job failed: its credit comes back and its unfinished look is deleted.
    async fn fail_gallery_job(&self, id: Uuid, error: &str) -> Result<(), ApiError> {
        let error: String = error.chars().take(1000).collect();
        tracing::warn!("gallery job {id} failed: {error}");
        let mut tx = self.pool.begin().await?;
        let asset: Option<Option<Uuid>> = sqlx::query_scalar(
            "UPDATE gallery_jobs SET status = 'failed', error = $2, finished_at = NOW(), \
             updated_at = NOW(), progress = jsonb_set(progress, '{step}', '\"failed\"') \
             WHERE id = $1 AND status IN ('queued', 'running') RETURNING asset_id",
        )
        .bind(id)
        .bind(&error)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(asset) = asset else {
            return Ok(());
        };
        change_credits(
            &mut tx,
            1,
            GalleryCreditReason::JobRefund,
            None,
            Some(id),
            Some("failed"),
        )
        .await?;
        if let Some(asset_id) = asset {
            sqlx::query("DELETE FROM game_assets WHERE id = $1 AND NOT built_in AND kind IN ('knight', 'visitor')")
                .bind(asset_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.emit_gallery_job_by_id(id).await
    }

    /// The image model's daily limit is used up: back to the queue until 00:01 UTC.
    async fn requeue_gallery_job(&self, id: Uuid, error: &str) -> Result<(), ApiError> {
        sqlx::query(
            "UPDATE gallery_jobs SET status = 'queued', next_attempt_at = $2, error = $3, \
             updated_at = NOW(), progress = jsonb_set(progress, '{step}', '\"waiting_daily_limit\"') \
             WHERE id = $1 AND status = 'running'",
        )
        .bind(id)
        .bind(next_utc_day())
        .bind(error)
        .execute(&self.pool)
        .await?;
        self.emit_gallery_job_by_id(id).await
    }

    async fn create_job_asset(
        &self,
        job: &JobRow,
        params: &GalleryJobParams,
    ) -> Result<Option<Uuid>, ApiError> {
        let blank = match self
            .pixelator
            .blank(GALLERY_SHEET_WIDTH, GALLERY_SHEET_HEIGHT)
            .await
        {
            Ok(png) => png,
            Err(e) => {
                self.fail_gallery_job(job.id, &e.message()).await?;
                return Ok(None);
            }
        };
        let meta = CharacterMeta {
            archetype: params.archetype,
            look: params.look,
            gender: params.gender,
            style_notes: params.style_notes.clone(),
            crest_color: params.crest_color.clone(),
            pixelation: params.pixelation,
            assign_to_agent_id: params.assign_to_agent_id,
            origin: Some("ai".to_string()),
            model: Some(self.monster_gen.config().model.clone()),
            job_id: Some(job.id),
        };
        let id = new_uuid_v7();
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO game_assets (id, kind, key, name, built_in, placeholder, enabled, energy, \
             tier, frame_width, frame_height, animations, sheet_png, sheet_width, sheet_height, \
             portrait_png, review_status, meta, tags, pose_generations_used, pose_allowance) \
             VALUES ($1, $2, NULL, $3, FALSE, FALSE, TRUE, 'any', 'normal', $4, $4, $5, $6, $7, $8, \
             NULL, 'pending', $9, '{}', 0, $10)",
        )
        .bind(id)
        .bind(params.kind)
        .bind(default_name(params.kind, params.archetype, params.look, params.gender))
        .bind(GALLERY_FRAME_SIZE)
        .bind(character_animations())
        .bind(&blank)
        .bind(GALLERY_SHEET_WIDTH)
        .bind(GALLERY_SHEET_HEIGHT)
        .bind(Json(&meta))
        .bind(GALLERY_POSE_ALLOWANCE)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE gallery_jobs SET asset_id = $2, updated_at = NOW() WHERE id = $1")
            .bind(job.id)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(Some(id))
    }

    async fn load_sources(&self, asset_id: Uuid) -> Result<HashMap<String, Vec<u8>>, ApiError> {
        let rows: Vec<(String, Vec<u8>)> =
            sqlx::query_as("SELECT role, png FROM game_asset_sources WHERE asset_id = $1")
                .bind(asset_id)
                .fetch_all(&self.pool)
                .await?;
        Ok(rows.into_iter().collect())
    }

    async fn store_source(
        &self,
        asset_id: Uuid,
        role: &str,
        png: &[u8],
        mime: &str,
    ) -> Result<(), ApiError> {
        sqlx::query(
            "INSERT INTO game_asset_sources (asset_id, role, png, mime, created_at) \
             VALUES ($1, $2, $3, $4, NOW()) \
             ON CONFLICT (asset_id, role) DO UPDATE SET png = EXCLUDED.png, mime = EXCLUDED.mime, \
             created_at = NOW()",
        )
        .bind(asset_id)
        .bind(role)
        .bind(png)
        .bind(mime)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The sheet and portrait from `sources` (`reference` required).
    async fn pixelate_sources(
        &self,
        kind: GalleryKind,
        params: GalleryPixelParams,
        sources: &HashMap<String, Vec<u8>>,
    ) -> Result<PixelatedCharacter, PixelatorError> {
        let reference = sources
            .get("reference")
            .ok_or_else(|| PixelatorError::Rejected {
                message: "no reference image".to_string(),
                failed: Some("reference".to_string()),
            })?;
        let poses = GalleryPose::ALL
            .into_iter()
            .filter_map(|p| sources.get(&p.source_role()).map(|png| (p, png.as_slice())))
            .collect();
        self.pixelator
            .character(
                kind,
                params,
                &CharacterImages {
                    reference,
                    portrait: sources.get("portrait").map(Vec::as_slice),
                    poses,
                },
            )
            .await
    }

    async fn save_pixelated(
        &self,
        asset_id: Uuid,
        px: &PixelatedCharacter,
    ) -> Result<(), ApiError> {
        sqlx::query(
            "UPDATE game_assets SET sheet_png = $2, portrait_png = $3, \
             meta = jsonb_set(meta, '{pixelation}', $4), updated_at = NOW() WHERE id = $1",
        )
        .bind(asset_id)
        .bind(&px.sheet)
        .bind(&px.portrait)
        .bind(Json(px.params))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Re-pixelates the look after `step`'s new image; an image that can't be cut out is an
    /// `Image` error (generate it again).
    async fn pixelate_after_step(
        &self,
        asset_id: Uuid,
        params: &GalleryJobParams,
        step: Step,
    ) -> Result<(), StepPixelError> {
        let sources = self
            .load_sources(asset_id)
            .await
            .map_err(|e| StepPixelError::Fatal(e.message().to_string()))?;
        let px = match self
            .pixelate_sources(params.kind, params.pixelation, &sources)
            .await
        {
            Ok(px) => px,
            Err(PixelatorError::Rejected { message, failed })
                if step == Step::Reference && failed.as_deref() == Some("reference") =>
            {
                return Err(StepPixelError::Image(message));
            }
            Err(e) => return Err(StepPixelError::Fatal(e.message())),
        };
        let image_error = match step {
            Step::Pose(p) => px.pose_errors.get(p.as_str()).cloned(),
            Step::Portrait => px.portrait_error.clone(),
            _ => None,
        };
        if let Some(message) = image_error {
            return Err(StepPixelError::Image(message));
        }
        self.save_pixelated(asset_id, &px)
            .await
            .map_err(|e| StepPixelError::Fatal(e.message().to_string()))
    }

    /// Generates, stores and checks one image of a job, retrying failures.
    async fn generate_job_image(
        &self,
        job: &JobRow,
        params: &GalleryJobParams,
        asset_id: Uuid,
        step: Step,
    ) -> Result<ImageOutcome, ApiError> {
        let role = step.name();
        let prompt = match step {
            Step::Reference => reference_prompt(params),
            Step::Portrait => portrait_prompt(params, None),
            Step::Pose(p) => pose_prompt(params, p, None),
            Step::Assemble => return Ok(ImageOutcome::Stored),
        };
        let attachment = if step == Step::Reference {
            None
        } else {
            let (png, _, _) = self.gallery_source(asset_id, "reference").await?;
            input_image(png)
        };
        let what = format!("gallery {role} (job {})", job.id);
        let mut attempt = 0;
        loop {
            attempt += 1;
            let error = match self
                .monster_gen
                .generate_image(&what, &prompt, attachment.as_ref())
                .await
            {
                Ok((image, _left)) => {
                    self.store_source(asset_id, &role, &image.bytes, &image.mime)
                        .await?;
                    match self.pixelate_after_step(asset_id, params, step).await {
                        Ok(()) => return Ok(ImageOutcome::Stored),
                        Err(StepPixelError::Image(message)) => {
                            sqlx::query(
                                "DELETE FROM game_asset_sources WHERE asset_id = $1 AND role = $2",
                            )
                            .bind(asset_id)
                            .bind(&role)
                            .execute(&self.pool)
                            .await?;
                            format!("the {role} image could not be pixelated: {message}")
                        }
                        Err(StepPixelError::Fatal(message)) => {
                            self.fail_gallery_job(job.id, &message).await?;
                            return Ok(ImageOutcome::Stopped);
                        }
                    }
                }
                Err(e @ GenerateError::DailyLimit { .. }) => {
                    self.requeue_gallery_job(job.id, &e.message()).await?;
                    return Ok(ImageOutcome::Stopped);
                }
                Err(e @ (GenerateError::NotConfigured | GenerateError::BadRequest(_))) => {
                    self.fail_gallery_job(job.id, &e.message()).await?;
                    return Ok(ImageOutcome::Stopped);
                }
                Err(GenerateError::Upstream(message)) => message,
            };
            sqlx::query(
                "UPDATE gallery_jobs SET attempts = attempts + 1, error = $2, updated_at = NOW() \
                 WHERE id = $1",
            )
            .bind(job.id)
            .bind(&error)
            .execute(&self.pool)
            .await?;
            if attempt >= self.gallery_tuning.image_attempts.max(1) {
                self.fail_gallery_job(job.id, &format!("{role}: {error}"))
                    .await?;
                return Ok(ImageOutcome::Stopped);
            }
            self.emit_gallery_job_by_id(job.id).await?;
            tokio::time::sleep(self.gallery_tuning.retry_delay * attempt).await;
        }
    }

    /// Draws a job's character: the steps whose image isn't stored yet, then the final sheet.
    async fn process_gallery_job(&self, job: JobRow) -> Result<(), ApiError> {
        let params = job.params.0.clone();
        self.set_job_progress(job.id, "prepare", 0).await?;
        if let Err(e) = self.pixelator.ping().await {
            return self.fail_gallery_job(job.id, &e.message()).await;
        }
        let existing =
            match job.asset_id {
                Some(id) => sqlx::query_scalar::<_, Uuid>(
                    "SELECT id FROM game_assets WHERE id = $1 AND kind IN ('knight', 'visitor')",
                )
                .bind(id)
                .fetch_optional(&self.pool)
                .await?,
                None => None,
            };
        let asset_id = match existing {
            Some(id) => id,
            None => match self.create_job_asset(&job, &params).await? {
                Some(id) => id,
                None => return Ok(()),
            },
        };
        let mut have: HashSet<String> = sqlx::query_scalar::<_, String>(
            "SELECT role FROM game_asset_sources WHERE asset_id = $1",
        )
        .bind(asset_id)
        .fetch_all(&self.pool)
        .await?
        .into_iter()
        .collect();

        for (done, step) in Step::all().into_iter().enumerate() {
            let done = done as i32;
            if step == Step::Assemble {
                self.set_job_progress(job.id, "assemble", done).await?;
                let sources = self.load_sources(asset_id).await?;
                match self
                    .pixelate_sources(params.kind, params.pixelation, &sources)
                    .await
                {
                    Ok(px) => {
                        if let Err(e) = self.save_pixelated(asset_id, &px).await {
                            return self.fail_gallery_job(job.id, e.message()).await;
                        }
                    }
                    Err(e) => return self.fail_gallery_job(job.id, &e.message()).await,
                }
                let poses = sources.keys().filter(|r| r.starts_with("pose:")).count() as i32;
                sqlx::query(
                    "UPDATE game_assets SET pose_generations_used = GREATEST(pose_generations_used, $2) \
                     WHERE id = $1",
                )
                .bind(asset_id)
                .bind(poses)
                .execute(&self.pool)
                .await?;
                break;
            }
            let role = step.name();
            if have.contains(&role) {
                continue;
            }
            self.set_job_progress(job.id, &role, done).await?;
            match self
                .generate_job_image(&job, &params, asset_id, step)
                .await?
            {
                ImageOutcome::Stored => {
                    have.insert(role);
                }
                ImageOutcome::Stopped => return Ok(()),
            }
        }

        sqlx::query(
            "UPDATE gallery_jobs SET status = 'done', error = NULL, finished_at = NOW(), \
             updated_at = NOW(), progress = $2 WHERE id = $1 AND status = 'running'",
        )
        .bind(job.id)
        .bind(Json(GalleryJobProgress {
            step: "done".to_string(),
            done: GALLERY_JOB_STEPS,
            total: GALLERY_JOB_STEPS,
        }))
        .execute(&self.pool)
        .await?;
        tracing::info!(
            "gallery job {} done: look {asset_id} waits for review",
            job.id
        );
        self.emit_gallery_job_by_id(job.id).await
    }

    // =========================================================================
    // Regenerate & re-pixelate
    // =========================================================================

    /// Takes one pose generation of the look; past the allowance, a credit buys another 16.
    /// Returns whether a credit was spent.
    async fn reserve_pose_generation(&self, id: Uuid) -> Result<bool, ApiError> {
        let mut tx = self.pool.begin().await?;
        let (used, allowance): (i32, i32) = sqlx::query_as(
            "SELECT pose_generations_used, pose_allowance FROM game_assets WHERE id = $1 FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| not_found(id))?;
        let extend = used >= allowance;
        if extend {
            let spent = change_credits(
                &mut tx,
                -1,
                GalleryCreditReason::PoseExtension,
                Some(id),
                None,
                Some("16 more pose generations"),
            )
            .await?;
            if spent.is_none() {
                return Err(ApiError::insufficient_credits(format!(
                    "this look used its {allowance} pose generations; another 16 cost 1 credit and \
                     there are none left"
                )));
            }
        }
        sqlx::query(
            "UPDATE game_assets SET pose_generations_used = pose_generations_used + 1, \
             pose_allowance = pose_allowance + $2 WHERE id = $1",
        )
        .bind(id)
        .bind(if extend { GALLERY_POSE_ALLOWANCE } else { 0 })
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(extend)
    }

    /// Gives back a pose generation taken by `reserve_pose_generation` (and its credit).
    async fn release_pose_generation(&self, id: Uuid, extended: bool) -> Result<(), ApiError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "UPDATE game_assets SET pose_generations_used = GREATEST(pose_generations_used - 1, 0), \
             pose_allowance = GREATEST(pose_allowance - $2, 0) WHERE id = $1",
        )
        .bind(id)
        .bind(if extended { GALLERY_POSE_ALLOWANCE } else { 0 })
        .execute(&mut *tx)
        .await?;
        if extended {
            change_credits(
                &mut tx,
                1,
                GalleryCreditReason::PoseRefund,
                Some(id),
                None,
                Some("the regeneration failed"),
            )
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// `POST /api/gallery/{id}/poses/{pose}/regenerate`: draws the portrait or one pose again
    /// (synchronously) from the look's reference, re-pixelates and saves. Counts against the
    /// look's pose allowance; a failure gives it back.
    pub async fn regenerate_gallery_image(
        &self,
        id: Uuid,
        target: RegenerateTarget,
        req: RegenerateGalleryPoseRequest,
    ) -> Result<GalleryAssetDetail, GalleryError> {
        let notes = clean_notes(req.notes.as_deref(), "notes")?;
        let row = self.character_row(id).await?;
        if row.built_in {
            return Err(ApiError::conflict(format!(
                "'{}' is a code-drawn placeholder: it has no AI images to regenerate",
                row.name
            ))
            .into());
        }
        self.refuse_while_generating(id).await?;
        let mut sources = self.load_sources(id).await?;
        let Some(reference) = sources.get("reference").cloned() else {
            return Err(ApiError::conflict("this look has no reference image to draw from").into());
        };
        if !self.monster_gen.config().is_configured() {
            return Err(GalleryError::Generate(GenerateError::NotConfigured));
        }
        let meta = CharacterMeta::parse(&row.meta);
        let params = meta.job_params(row.kind);
        let prompt = match target {
            RegenerateTarget::Portrait => portrait_prompt(&params, notes.as_deref()),
            RegenerateTarget::Pose(p) => pose_prompt(&params, p, notes.as_deref()),
        };
        let extended = self.reserve_pose_generation(id).await?;
        let role = target.role();
        let image = match self
            .monster_gen
            .generate_image(
                &format!("gallery regenerate {role} ({id})"),
                &prompt,
                input_image(reference).as_ref(),
            )
            .await
        {
            Ok((image, _)) => image,
            Err(e) => {
                self.release_pose_generation(id, extended).await?;
                return Err(GalleryError::Generate(e));
            }
        };
        sources.insert(role.clone(), image.bytes.clone());
        let px = match self
            .pixelate_sources(row.kind, params.pixelation, &sources)
            .await
        {
            Ok(px) => px,
            Err(e) => {
                self.release_pose_generation(id, extended).await?;
                return Err(pixel_api_error(e).into());
            }
        };
        let image_error = match target {
            RegenerateTarget::Portrait => px.portrait_error.clone(),
            RegenerateTarget::Pose(p) => px.pose_errors.get(p.as_str()).cloned(),
        };
        if let Some(message) = image_error {
            self.release_pose_generation(id, extended).await?;
            return Err(ApiError::unprocessable(format!(
                "the new {role} image could not be pixelated ({message}); the look is unchanged"
            ))
            .into());
        }
        self.store_source(id, &role, &image.bytes, &image.mime)
            .await?;
        self.save_pixelated(id, &px).await?;
        Ok(self.get_gallery_asset(id).await?)
    }

    /// `POST /api/gallery/{id}/repixelate`: the look again from its raw images with other
    /// settings; `dry_run` only previews.
    pub async fn repixelate_gallery_asset(
        &self,
        id: Uuid,
        req: RepixelateGalleryRequest,
    ) -> Result<RepixelateGalleryResponse, ApiError> {
        let row = self.character_row(id).await?;
        self.refuse_while_generating(id).await?;
        let sources = self.load_sources(id).await?;
        if !sources.contains_key("reference") {
            return Err(ApiError::conflict(format!(
                "'{}' has no raw AI images: only generated looks can be re-pixelated",
                row.name
            )));
        }
        let meta = CharacterMeta::parse(&row.meta);
        let params = meta
            .pixelation
            .merged(&req.params.clone().unwrap_or_default());
        let px = self
            .pixelate_sources(row.kind, params, &sources)
            .await
            .map_err(pixel_api_error)?;
        let mut warnings: Vec<String> = px
            .pose_errors
            .iter()
            .map(|(pose, message)| format!("{pose}: {message}"))
            .collect();
        if let Some(message) = &px.portrait_error {
            warnings.push(format!("portrait: {message}"));
        }
        let asset = if req.dry_run {
            None
        } else {
            self.save_pixelated(id, &px).await?;
            Some(self.get_gallery_asset(id).await?)
        };
        Ok(RepixelateGalleryResponse {
            dry_run: req.dry_run,
            params: px.params,
            sheet_data_url: data_url(&px.sheet),
            portrait_data_url: data_url(&px.portrait),
            warnings,
            asset,
        })
    }
}

fn look_urls(r: &CharacterRow) -> LookUrls {
    let meta = CharacterMeta::parse(&r.meta);
    LookUrls {
        id: r.id,
        kind: r.kind,
        status: r.review_status,
        built_in: r.built_in,
        look: meta.look,
        gender: meta.gender,
        sheet_url: sheet_url(r.id, r.updated_at),
        portrait_url: r.has_portrait.then(|| portrait_url(r.id, r.updated_at)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_are_valid_and_keyed_like_the_placeholders() {
        let mut keys = HashSet::new();
        for c in BUILTIN_CHARACTERS {
            assert!(keys.insert(c.key), "{} twice", c.key);
            assert_eq!(
                png_dimensions(c.sheet).unwrap(),
                (288, 384),
                "{}.png",
                c.key
            );
            assert_eq!(png_dimensions(c.portrait).unwrap(), (96, 96), "{}", c.key);
            assert!(c.sheet.len() <= GAME_SHEET_MAX_BYTES);
            let expected = match c.kind {
                GalleryKind::Knight => knight_placeholder_key(c.archetype.unwrap(), c.gender),
                GalleryKind::Visitor => visitor_placeholder_key(c.look.unwrap(), c.gender),
            };
            assert_eq!(c.key, expected);
        }
        assert_eq!(
            knight_placeholder_key(KnightArchetype::LoreWarden, KnightGender::Female),
            "knight-lore-warden-female"
        );
        assert_eq!(
            default_name(
                GalleryKind::Visitor,
                None,
                Some(VisitorLook::Scribe),
                KnightGender::Male
            ),
            "Scribe (male)"
        );
    }

    /// The seeded copies match the art in packages/ui (regenerated art must be copied again into
    /// `assets/guild/characters/`; already seeded rows keep their old art).
    #[test]
    fn builtin_pngs_match_the_packages_ui_art() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/ui/src/assets/sprites/guild/characters");
        for c in BUILTIN_CHARACTERS {
            for (suffix, bytes) in [("", c.sheet), ("-portrait", c.portrait)] {
                let path = dir.join(format!("{}{suffix}.png", c.key));
                let ui = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
                assert!(
                    ui == bytes,
                    "{} differs from the backend copy: cp packages/ui/src/assets/sprites/guild/\
                     characters/*.png backend/crates/intelligence/assets/guild/characters/",
                    path.display()
                );
            }
        }
    }

    #[test]
    fn the_character_animations_match_the_layout() {
        let layout: Value = serde_json::from_str(include_str!(
            "../../../../packages/ui/src/assets/sprites/guild/character-layout.json"
        ))
        .unwrap();
        assert_eq!(layout["animations"], character_animations());
        assert_eq!(layout["meta"]["size"]["w"], GALLERY_SHEET_WIDTH);
        assert_eq!(layout["meta"]["size"]["h"], GALLERY_SHEET_HEIGHT);
    }

    #[test]
    fn tags_targets_and_inputs_are_checked() {
        assert_eq!(
            normalize_tags(&[
                "  Cool   Hero ".into(),
                "cool hero".into(),
                " ".into(),
                "red".into()
            ])
            .unwrap(),
            ["cool hero", "red"]
        );
        assert!(normalize_tags(&["x".repeat(33)]).is_err());
        assert!(normalize_tags(&(0..13).map(|i| format!("t{i}")).collect::<Vec<_>>()).is_err());

        assert_eq!(
            RegenerateTarget::parse("portrait"),
            Some(RegenerateTarget::Portrait)
        );
        assert_eq!(
            RegenerateTarget::parse("walk_ne"),
            Some(RegenerateTarget::Pose(GalleryPose::WalkNe))
        );
        assert_eq!(RegenerateTarget::parse("idle"), None);
        assert_eq!(RegenerateTarget::parse("slump"), None);

        assert_eq!(
            clean_crest(Some(" #aa11ff ")).unwrap().as_deref(),
            Some("#AA11FF")
        );
        assert!(clean_crest(Some("red")).is_err());
        assert_eq!(clean_crest(Some("  ")).unwrap(), None);
        assert!(clean_notes(Some(&"x".repeat(501)), "notes").is_err());

        assert_eq!(Step::all().len() as i32, GALLERY_JOB_STEPS);
        assert_eq!(Step::Pose(GalleryPose::Kneel).name(), "pose:kneel");
    }

    #[test]
    fn visitor_looks_are_picked_by_look_gender_and_seed() {
        let look = |n: u8, look: VisitorLook, gender: KnightGender| LookUrls {
            id: Uuid::from_bytes([n; 16]),
            kind: GalleryKind::Visitor,
            status: GalleryReviewStatus::Approved,
            built_in: false,
            look: Some(look),
            gender,
            sheet_url: format!("/s/{n}"),
            portrait_url: None,
        };
        let choices = vec![
            look(1, VisitorLook::Scribe, KnightGender::Male),
            look(2, VisitorLook::Scribe, KnightGender::Female),
            look(3, VisitorLook::Scribe, KnightGender::Female),
            look(4, VisitorLook::Courier, KnightGender::Male),
        ];
        let pick =
            |l, g, seed| pick_visitor_look(&choices, l, g, seed).map(|c| c.sheet_url.clone());
        assert_eq!(
            pick(VisitorLook::Scribe, KnightGender::Female, 0).unwrap(),
            "/s/2"
        );
        assert_eq!(
            pick(VisitorLook::Scribe, KnightGender::Female, 1).unwrap(),
            "/s/3"
        );
        assert_eq!(
            pick(VisitorLook::Scribe, KnightGender::Male, 7).unwrap(),
            "/s/1"
        );
        // No courier woman: any courier.
        assert_eq!(
            pick(VisitorLook::Courier, KnightGender::Female, 5).unwrap(),
            "/s/4"
        );
        // No pilgrim at all: any visitor look.
        assert!(pick(VisitorLook::Pilgrim, KnightGender::Male, 9).is_some());
        assert!(pick_visitor_look(&[], VisitorLook::Pilgrim, KnightGender::Male, 1).is_none());
    }

    #[test]
    fn the_png_encoder_writes_valid_pngs() {
        let png = rgba_png(300, 200, |x, y| [x as u8, y as u8, 0, 255]);
        assert_eq!(png_dimensions(&png).unwrap(), (300, 200));
    }
}
