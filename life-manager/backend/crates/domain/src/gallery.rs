//! Character gallery (`/api/gallery*`, owned by the intelligence service): the looks of guild
//! knights and visitors, stored as `game_assets` rows of kind `knight` / `visitor`.
//!
//! A look is a 288×384 sprite sheet (48×48 frames, 6 columns × 8 rows: idle 4, walk_se 6,
//! walk_ne 6, work 4, kneel 2, sleep 2, slump 2, victory 4; anchor (24, 45)) plus a 96×96 portrait.
//! AI looks come from gallery jobs (one at a time, a background worker): the image model draws a
//! reference, a portrait bust and six poses, which the server pixelates with the codixel core; the
//! raw images stay in `game_asset_sources`, so re-pixelating is free. New looks wait for review
//! (`pending`); knights and visitors only wear `approved` ones.
//!
//! Credits: 1 credit = 1 character with 16 pose generations (the initial 6 poses included; the
//! reference and the portrait don't count). Past the allowance, a regeneration spends 1 credit,
//! which adds another 16. `NANOBANANA_DAILY_LIMIT` stays a hard cap on top of credits.

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    agents::{KnightArchetype, KnightGender},
    guild::VisitorLook,
};

pub const GALLERY_FRAME_SIZE: i32 = 48;
pub const GALLERY_SHEET_COLUMNS: i32 = 6;
pub const GALLERY_SHEET_ROWS: i32 = 8;
pub const GALLERY_SHEET_WIDTH: i32 = GALLERY_FRAME_SIZE * GALLERY_SHEET_COLUMNS;
pub const GALLERY_SHEET_HEIGHT: i32 = GALLERY_FRAME_SIZE * GALLERY_SHEET_ROWS;
pub const GALLERY_PORTRAIT_SIZE: i32 = 96;
/// Pose generations one credit buys (per character).
pub const GALLERY_POSE_ALLOWANCE: i32 = 16;
/// Characters one `POST /api/gallery/jobs` may ask for.
pub const GALLERY_JOB_MAX_COUNT: i64 = 20;
/// Credits one `POST /api/gallery/credits` may add.
pub const GALLERY_CREDITS_ADD_MAX: i32 = 1000;
pub const GALLERY_STYLE_NOTES_MAX_CHARS: usize = 500;
pub const GALLERY_MAX_TAGS: usize = 12;
pub const GALLERY_TAG_MAX_CHARS: usize = 32;

/// Who wears a look: a guild knight or a tavern visitor.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    ToSchema,
    JsonSchema,
    sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GalleryKind {
    Knight,
    Visitor,
}

impl GalleryKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Knight => "knight",
            Self::Visitor => "visitor",
        }
    }
}

/// Review state: AI looks start `pending`; only `approved` looks are worn and offered.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    ToSchema,
    JsonSchema,
    sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GalleryReviewStatus {
    Pending,
    Approved,
    Rejected,
    Retired,
}

impl GalleryReviewStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
            Self::Retired => "retired",
        }
    }
}

/// The gender asked for in a generation request (`mixed` alternates female / male).
#[derive(
    Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum GalleryGenderChoice {
    Male,
    Female,
    #[default]
    Mixed,
}

/// An AI pose of a character (rows of the sheet; `idle` comes from the base, `slump` from kneel).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GalleryPose {
    WalkSe,
    WalkNe,
    Work,
    Kneel,
    Sleep,
    Victory,
}

impl GalleryPose {
    pub const ALL: [GalleryPose; 6] = [
        GalleryPose::WalkSe,
        GalleryPose::WalkNe,
        GalleryPose::Work,
        GalleryPose::Kneel,
        GalleryPose::Sleep,
        GalleryPose::Victory,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::WalkSe => "walk_se",
            Self::WalkNe => "walk_ne",
            Self::Work => "work",
            Self::Kneel => "kneel",
            Self::Sleep => "sleep",
            Self::Victory => "victory",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|p| p.as_str() == raw.trim().to_ascii_lowercase())
    }

    /// `pose:<name>`: its row in `game_asset_sources`.
    pub fn source_role(self) -> String {
        format!("pose:{}", self.as_str())
    }
}

/// Pixelation settings (the web wizard's): palette size, dark outline, background tolerance,
/// pixels eroded off the cut-out's edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryPixelParams {
    /// Palette size of the base, 4-24 (poses and the portrait reuse the base palette).
    pub colors: i32,
    pub outline: bool,
    /// How far a colour may be from the chroma-key background and still be removed, 0-160.
    pub tolerance: i32,
    /// Pixels cut off the cut-out's outer edge (a halo of the background), 0-2.
    pub erode: i32,
}

impl Default for GalleryPixelParams {
    fn default() -> Self {
        Self {
            colors: 16,
            outline: false,
            tolerance: 48,
            erode: 0,
        }
    }
}

impl GalleryPixelParams {
    /// Every value clamped to its range.
    pub fn clamped(self) -> Self {
        Self {
            colors: self.colors.clamp(4, 24),
            outline: self.outline,
            tolerance: self.tolerance.clamp(0, 160),
            erode: self.erode.clamp(0, 2),
        }
    }

    pub fn merged(self, patch: &GalleryPixelParamsPatch) -> Self {
        Self {
            colors: patch.colors.unwrap_or(self.colors),
            outline: patch.outline.unwrap_or(self.outline),
            tolerance: patch.tolerance.unwrap_or(self.tolerance),
            erode: patch.erode.unwrap_or(self.erode),
        }
        .clamped()
    }
}

/// Pixelation settings in a request: any field may be left out (kept from the current ones).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GalleryPixelParamsPatch {
    pub colors: Option<i32>,
    pub outline: Option<bool>,
    pub tolerance: Option<i32>,
    pub erode: Option<i32>,
}

/// A knight wearing a look (as its sprite and / or its portrait).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryAssetUser {
    pub id: Uuid,
    pub slug: String,
    pub name: String,
}

/// A look in the gallery (without its PNG bytes: `sheet_url`, `portrait_url`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryAsset {
    pub id: Uuid,
    pub kind: GalleryKind,
    /// Built-in key (`knight-paladin-male`, `visitor-scribe-female`, ...); `null` for AI looks.
    pub key: Option<String>,
    pub name: String,
    pub tags: Vec<String>,
    pub status: GalleryReviewStatus,
    /// The code-drawn placeholders shipped with the app (can't be deleted).
    pub built_in: bool,
    pub placeholder: bool,
    /// `ai` or `placeholder`.
    pub origin: String,
    /// Knights: the archetype the look was made for.
    pub archetype: Option<KnightArchetype>,
    /// Visitors: the look (traveler, courier, scribe, pilgrim).
    pub look: Option<VisitorLook>,
    pub gender: KnightGender,
    pub style_notes: Option<String>,
    pub crest_color: Option<String>,
    /// `/api/gallery/{id}/portrait.png?v=<updated_at ms>` (96×96).
    pub portrait_url: Option<String>,
    /// `/api/game/assets/{id}/sheet.png?v=<updated_at ms>` (288×384).
    pub sheet_url: String,
    pub frame_width: i32,
    pub frame_height: i32,
    pub sheet_width: i32,
    pub sheet_height: i32,
    pub pose_generations_used: i32,
    pub pose_allowance: i32,
    /// Pose generations left before the next one spends a credit.
    pub poses_left: i32,
    /// Knights wearing it (sprite or portrait).
    pub used_by: Vec<GalleryAssetUser>,
    /// A gallery job is still drawing it (it can't be reviewed or deleted yet).
    pub generating: bool,
    /// The job that made it (the active one while `generating`).
    pub job_id: Option<Uuid>,
    /// The settings it was pixelated with (used again by regenerations).
    pub pixelation: GalleryPixelParams,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// One raw AI image kept for a look (`game_asset_sources`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GallerySource {
    /// `reference`, `portrait` or `pose:<name>`.
    pub role: String,
    /// `/api/gallery/{id}/sources/{role}.png?v=<created_at ms>`.
    pub url: String,
    pub mime: String,
    pub bytes: i64,
    pub created_at: DateTime<Utc>,
}

/// `GET /api/gallery/{id}`: the look and its raw AI images.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryAssetDetail {
    #[serde(flatten)]
    pub asset: GalleryAsset,
    pub sources: Vec<GallerySource>,
}

/// `PATCH /api/gallery/{id}`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateGalleryAssetRequest {
    /// 1-60 characters.
    pub name: Option<String>,
    /// Replaces the tags: at most 12, each 1-32 characters (trimmed, lower-cased, deduplicated).
    pub tags: Option<Vec<String>>,
}

/// `POST /api/gallery/{id}/poses/{pose}/regenerate` (body optional).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RegenerateGalleryPoseRequest {
    /// Extra direction for the image model (up to 500 characters).
    pub notes: Option<String>,
}

/// `POST /api/gallery/{id}/repixelate`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RepixelateGalleryRequest {
    /// Changes to the look's current settings.
    #[serde(default)]
    pub params: Option<GalleryPixelParamsPatch>,
    /// Preview only: return the PNGs without saving anything.
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct RepixelateGalleryResponse {
    pub dry_run: bool,
    pub params: GalleryPixelParams,
    /// `data:image/png;base64,...` of the 288×384 sheet.
    pub sheet_data_url: String,
    /// `data:image/png;base64,...` of the 96×96 portrait.
    pub portrait_data_url: String,
    /// Poses whose image could not be pixelated with these settings (the base stands in).
    pub warnings: Vec<String>,
    /// The saved look (`null` for a dry run).
    pub asset: Option<GalleryAssetDetail>,
}

/// Why the credit balance changed.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GalleryCreditReason {
    /// The operator added credits.
    Added,
    /// A queued character reserved one.
    JobReserved,
    /// A character failed or was cancelled: its credit came back.
    JobRefund,
    /// A pose regeneration past the allowance bought another 16.
    PoseExtension,
    /// That regeneration failed: its credit came back.
    PoseRefund,
}

#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::FromRow,
)]
pub struct GalleryCreditLogEntry {
    pub id: Uuid,
    pub delta: i32,
    pub balance_after: i32,
    pub reason: GalleryCreditReason,
    pub asset_id: Option<Uuid>,
    pub job_id: Option<Uuid>,
    pub note: Option<String>,
    pub at: DateTime<Utc>,
}

/// `GET /api/gallery/credits`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryCredits {
    pub balance: i32,
    /// Newest first (the last 100 changes).
    pub log: Vec<GalleryCreditLogEntry>,
    /// Pose generations one credit buys (16).
    pub poses_per_credit: i32,
    /// `NANOBANANA_API` is set (otherwise jobs can't be queued).
    pub generator_configured: bool,
    /// `NANOBANANA_DAILY_LIMIT`: image generations per UTC day (a hard cap over credits).
    pub daily_limit: u32,
    pub generations_left_today: u32,
}

/// `POST /api/gallery/credits`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct AddGalleryCreditsRequest {
    /// 1-1000.
    pub add: i32,
}

#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Hash,
    Serialize,
    Deserialize,
    ToSchema,
    JsonSchema,
    sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GalleryJobStatus {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

impl GalleryJobStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

/// What one gallery job draws (one character).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryJobParams {
    pub kind: GalleryKind,
    pub archetype: Option<KnightArchetype>,
    pub look: Option<VisitorLook>,
    /// The character's gender (resolved from `requested_gender`).
    pub gender: KnightGender,
    pub requested_gender: GalleryGenderChoice,
    pub style_notes: Option<String>,
    pub crest_color: Option<String>,
    /// Knight to dress in the look once it is approved.
    pub assign_to_agent_id: Option<Uuid>,
    pub pixelation: GalleryPixelParams,
}

/// Where a job is: `step` is `queued`, `prepare`, `reference`, `portrait`, `pose:<name>`,
/// `assemble`, `done`, `waiting_daily_limit`, `failed` or `cancelled`; `done` of `total` steps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryJobProgress {
    pub step: String,
    pub done: i32,
    pub total: i32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GalleryJob {
    pub id: Uuid,
    pub params: GalleryJobParams,
    pub status: GalleryJobStatus,
    pub progress: GalleryJobProgress,
    /// The look being drawn (set once the job starts; `null` again if it failed).
    pub asset_id: Option<Uuid>,
    pub error: Option<String>,
    /// Image generations retried after an error.
    pub attempts: i32,
    /// A queued job waits until then (the daily limit resets at 00:00 UTC).
    pub next_attempt_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
}

/// `POST /api/gallery/jobs`: `count` characters, one credit each (reserved now, refunded when a
/// job fails or is cancelled).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateGalleryJobsRequest {
    /// 1-20, default 1.
    #[serde(default)]
    pub count: Option<i64>,
    pub kind: GalleryKind,
    /// Knights; default: the assigned knight's archetype, else the five in turn.
    #[serde(default)]
    pub archetype: Option<KnightArchetype>,
    /// Visitors; default: the four in turn.
    #[serde(default)]
    pub look: Option<VisitorLook>,
    /// Default: the assigned knight's gender, else `mixed`.
    #[serde(default)]
    pub gender: Option<GalleryGenderChoice>,
    /// Extra direction for the image model (up to 500 characters).
    #[serde(default)]
    pub style_notes: Option<String>,
    /// `#RRGGBB` for the outfit's accents; default: the assigned knight's crest colour.
    #[serde(default)]
    pub crest_color: Option<String>,
    /// Knight to dress in the look once approved (kind `knight` only).
    #[serde(default)]
    pub assign_to_agent_id: Option<Uuid>,
    #[serde(default)]
    pub pixelation: Option<GalleryPixelParamsPatch>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateGalleryJobsResponse {
    pub jobs: Vec<GalleryJob>,
    /// Credits left after the reservation.
    pub balance: i32,
}

/// `POST /api/agents/{id}/look`: dress the knight in an approved knight look (`null`: back to
/// its placeholder).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SetAgentLookRequest {
    pub asset_id: Option<Uuid>,
}
