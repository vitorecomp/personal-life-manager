//! Top-bar idle game: monster sprite sheets and their animation rows (`/api/game/*`, owned by the
//! intelligence service).
//!
//! A sheet is a PNG of 32×32 frames in 3 rows (idle, hurt, death); `animations` says how many
//! frames of each row to play and how fast. The bytes are served separately at `sheet_url`.

use chrono::{DateTime, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Width and height of one frame, in pixels.
pub const GAME_FRAME_SIZE: i32 = 32;
/// Rows of a sheet: idle, hurt, death.
pub const GAME_SHEET_ROWS: i32 = 3;
/// Widest accepted sheet, in frames (1024 px).
pub const GAME_SHEET_MAX_COLUMNS: i32 = 32;
/// Largest accepted PNG, in bytes (256 KB).
pub const GAME_SHEET_MAX_BYTES: usize = 256 * 1024;
/// Frames per second accepted for an animation.
pub const GAME_ANIMATION_FPS_RANGE: std::ops::RangeInclusive<i32> = 1..=30;
/// Length of an asset name, in characters.
pub const GAME_ASSET_NAME_MAX_CHARS: usize = 60;

#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    Serialize,
    Deserialize,
    ToSchema,
    JsonSchema,
    sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GameAssetKind {
    #[default]
    Monster,
}

impl GameAssetKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Monster => "monster",
        }
    }
}

/// Which kind of focus session a monster shows up for.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GameAssetEnergy {
    Quick,
    Shallow,
    Deep,
    Any,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema, sqlx::Type,
)]
#[sqlx(type_name = "TEXT", rename_all = "snake_case")]
#[serde(rename_all = "snake_case")]
pub enum GameAssetTier {
    Normal,
    Elite,
    Boss,
}

/// One animation: `frames` frames of sheet row `row`, from column 0, at `fps`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GameAnimation {
    pub row: i32,
    pub frames: i32,
    pub fps: i32,
    #[serde(rename = "loop")]
    pub looping: bool,
}

/// The three animations of a monster sheet (rows 0, 1, 2 by default).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GameAnimations {
    pub idle: GameAnimation,
    pub hurt: GameAnimation,
    pub death: GameAnimation,
}

impl Default for GameAnimations {
    /// idle 4 frames at 6 fps (looping), hurt 2 at 8, death 4 at 8.
    fn default() -> Self {
        Self {
            idle: GameAnimation {
                row: 0,
                frames: 4,
                fps: 6,
                looping: true,
            },
            hurt: GameAnimation {
                row: 1,
                frames: 2,
                fps: 8,
                looping: false,
            },
            death: GameAnimation {
                row: 2,
                frames: 4,
                fps: 8,
                looping: false,
            },
        }
    }
}

impl GameAnimations {
    /// `(name, animation)` for each animation, in row order.
    pub fn named(&self) -> [(&'static str, GameAnimation); 3] {
        [
            ("idle", self.idle),
            ("hurt", self.hurt),
            ("death", self.death),
        ]
    }

    /// These animations with the fields `patch` sets replaced.
    pub fn merged(mut self, patch: &GameAnimationsPatch) -> Self {
        for (slot, part) in [
            (&mut self.idle, &patch.idle),
            (&mut self.hurt, &patch.hurt),
            (&mut self.death, &patch.death),
        ] {
            if let Some(part) = part {
                *slot = part.apply_to(*slot);
            }
        }
        self
    }
}

/// Animations in a request: any animation, and any field of it, may be left out (POST fills the
/// gaps from the defaults, PATCH from the asset's current animations).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GameAnimationsPatch {
    pub idle: Option<GameAnimationPatch>,
    pub hurt: Option<GameAnimationPatch>,
    pub death: Option<GameAnimationPatch>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct GameAnimationPatch {
    pub row: Option<i32>,
    pub frames: Option<i32>,
    pub fps: Option<i32>,
    #[serde(rename = "loop")]
    pub looping: Option<bool>,
}

impl GameAnimationPatch {
    pub fn apply_to(&self, base: GameAnimation) -> GameAnimation {
        GameAnimation {
            row: self.row.unwrap_or(base.row),
            frames: self.frames.unwrap_or(base.frames),
            fps: self.fps.unwrap_or(base.fps),
            looping: self.looping.unwrap_or(base.looping),
        }
    }
}

/// A game asset (today: a monster) without its PNG bytes, which are at `sheet_url`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GameAsset {
    pub id: Uuid,
    pub kind: GameAssetKind,
    /// Built-in key (`slime`, `imp`, `golem`, `crowned_brute`); `null` for user assets.
    pub key: Option<String>,
    pub name: String,
    /// Built-ins can be disabled or get new art, but not be deleted.
    pub built_in: bool,
    /// Still the bundled placeholder art (cleared when the sheet is replaced).
    pub placeholder: bool,
    pub enabled: bool,
    pub energy: GameAssetEnergy,
    pub tier: GameAssetTier,
    pub frame_width: i32,
    pub frame_height: i32,
    pub animations: GameAnimations,
    /// `/api/game/assets/{id}/sheet.png?v=<updated_at as Unix epoch milliseconds>`.
    pub sheet_url: String,
    pub sheet_width: i32,
    pub sheet_height: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct CreateGameAssetRequest {
    #[serde(default)]
    pub kind: GameAssetKind,
    pub name: String,
    pub energy: GameAssetEnergy,
    pub tier: GameAssetTier,
    /// Default `true`.
    pub enabled: Option<bool>,
    /// Default: idle 4 frames at 6 fps (looping), hurt 2 at 8, death 4 at 8.
    pub animations: Option<GameAnimationsPatch>,
    /// The PNG, base64 (a `data:image/png;base64,` prefix is accepted).
    pub sheet_png_base64: String,
}

/// Any subset of the fields; replacing the sheet clears `placeholder`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct UpdateGameAssetRequest {
    pub name: Option<String>,
    pub energy: Option<GameAssetEnergy>,
    pub tier: Option<GameAssetTier>,
    pub enabled: Option<bool>,
    pub animations: Option<GameAnimationsPatch>,
    pub sheet_png_base64: Option<String>,
}

/// Longest operator text accepted by the AI generator, in characters.
pub const GAME_GENERATE_PROMPT_MAX_CHARS: usize = 1000;
/// Largest input image (decoded) accepted by the AI generator, in bytes (4 MB).
pub const GAME_GENERATE_IMAGE_MAX_BYTES: usize = 4 * 1024 * 1024;

/// What the AI monster generator draws: the reference creature, or one pose of an approved base.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GameGenerateStep {
    Reference,
    Pose,
}

/// A pose drawn from the approved base: `idle_alt` (breathing in, slightly squashed), `hurt`
/// (recoiling to the right), `death_fall` (collapsing), `death_down` (lying defeated).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GameGeneratePose {
    IdleAlt,
    Hurt,
    DeathFall,
    DeathDown,
}

impl GameGeneratePose {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::IdleAlt => "idle_alt",
            Self::Hurt => "hurt",
            Self::DeathFall => "death_fall",
            Self::DeathDown => "death_down",
        }
    }
}

/// `POST /api/game/generate`. `reference`: `prompt` and/or `reference_png_base64` (an image of the
/// operator's to start from). `pose`: `pose` and `base_png_base64` (the approved base), `prompt`
/// optional. Images are PNG or JPEG, at most 4 MB decoded (a `data:` URL prefix is accepted).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GenerateGameImageRequest {
    pub step: GameGenerateStep,
    /// Required for `step: "pose"`.
    #[serde(default)]
    pub pose: Option<GameGeneratePose>,
    /// The operator's description (up to 1000 characters); the server wraps it in its own prompt.
    #[serde(default)]
    pub prompt: Option<String>,
    /// `reference` step: optional image to base the creature on.
    #[serde(default)]
    pub reference_png_base64: Option<String>,
    /// `pose` step: the approved base image (required).
    #[serde(default)]
    pub base_png_base64: Option<String>,
}

/// One generated image, as the model returned it (usually a PNG; see `mime`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema, JsonSchema)]
pub struct GenerateGameImageResponse {
    /// The image bytes, base64 (standard alphabet, padded).
    pub png_base64: String,
    /// The image's MIME type as the provider reported it (usually `image/png`).
    pub mime: String,
    /// The image model that drew it.
    pub model: String,
    pub step: GameGenerateStep,
    /// The pose drawn (`null` for `reference`).
    pub pose: Option<GameGeneratePose>,
    /// Generations this server process still allows today (UTC day).
    pub remaining_today: u32,
}
