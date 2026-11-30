//! Top-bar idle game assets (`game_assets`, owned by the intelligence service): the monster sprite
//! sheets the web game loads, their validation, and the four built-ins seeded at startup.
//!
//! Sheets are PNGs of 32×32 frames in 3 rows (idle, hurt, death), at most 256 KB and 32 frames
//! wide. The PNG is checked by hand (signature, a well-formed IHDR with a valid CRC, chunks that
//! stay inside the file, IDAT and IEND), so no image crate is needed; the browser decodes it.

use base64::Engine;
use chrono::{DateTime, Utc};
use hermes_domain::{
    ApiError, CreateGameAssetRequest, GAME_ANIMATION_FPS_RANGE, GAME_ASSET_NAME_MAX_CHARS,
    GAME_FRAME_SIZE, GAME_SHEET_MAX_BYTES, GAME_SHEET_MAX_COLUMNS, GAME_SHEET_ROWS, GameAnimations,
    GameAsset, GameAssetEnergy, GameAssetKind, GameAssetTier, UpdateGameAssetRequest, new_uuid_v7,
};
use sqlx::types::Json;
use uuid::Uuid;

use crate::service::IntelligenceService;

/// A monster that ships with the app (bundled placeholder art until the operator replaces it).
#[derive(Debug, Clone, Copy)]
pub struct BuiltinMonster {
    pub key: &'static str,
    pub name: &'static str,
    pub energy: GameAssetEnergy,
    pub tier: GameAssetTier,
    pub png: &'static [u8],
}

/// The built-in monsters, inserted at startup when their key is missing.
pub const BUILTIN_MONSTERS: [BuiltinMonster; 4] = [
    BuiltinMonster {
        key: "slime",
        name: "Slime",
        energy: GameAssetEnergy::Quick,
        tier: GameAssetTier::Normal,
        png: include_bytes!("../assets/game/monsters/slime.png"),
    },
    BuiltinMonster {
        key: "imp",
        name: "Imp",
        energy: GameAssetEnergy::Shallow,
        tier: GameAssetTier::Normal,
        png: include_bytes!("../assets/game/monsters/imp.png"),
    },
    BuiltinMonster {
        key: "golem",
        name: "Golem",
        energy: GameAssetEnergy::Deep,
        tier: GameAssetTier::Normal,
        png: include_bytes!("../assets/game/monsters/golem.png"),
    },
    BuiltinMonster {
        key: "crowned_brute",
        name: "Crowned Brute",
        energy: GameAssetEnergy::Any,
        tier: GameAssetTier::Boss,
        png: include_bytes!("../assets/game/monsters/crowned_brute.png"),
    },
];

/// A sheet that passed [`validate_sheet`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidSheet {
    pub png: Vec<u8>,
    pub width: i32,
    pub height: i32,
}

/// A sheet's bytes and the `updated_at` its ETag comes from.
#[derive(Debug, Clone)]
pub struct GameAssetSheet {
    pub png: Vec<u8>,
    pub updated_at: DateTime<Utc>,
}

impl GameAssetSheet {
    /// Strong ETag from `updated_at` (microseconds, Postgres' precision).
    pub fn etag(&self) -> String {
        format!("\"{}\"", self.updated_at.timestamp_micros())
    }
}

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Width and height of a PNG after checking its structure: the signature, an IHDR first chunk
/// (13 bytes, valid CRC, non-zero size, a legal bit depth / colour type pair, standard
/// compression, filter and interlace methods), every chunk inside the file, an IDAT and an IEND.
pub fn png_dimensions(bytes: &[u8]) -> Result<(u32, u32), ApiError> {
    if bytes.len() < PNG_SIGNATURE.len() || bytes[..PNG_SIGNATURE.len()] != PNG_SIGNATURE {
        return Err(ApiError::bad_request(
            "the sheet is not a PNG file (bad PNG signature)",
        ));
    }
    let mut pos = PNG_SIGNATURE.len();
    let mut dims: Option<(u32, u32)> = None;
    let mut has_image_data = false;
    loop {
        let Some(header) = bytes.get(pos..pos + 8) else {
            return Err(ApiError::bad_request(
                "the PNG is truncated (it ends before its IEND chunk)",
            ));
        };
        let length = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let chunk_type = &header[4..8];
        let data_start = pos + 8;
        let crc_start = data_start.saturating_add(length);
        let Some(crc_bytes) = crc_start
            .checked_add(4)
            .and_then(|end| bytes.get(crc_start..end))
        else {
            return Err(ApiError::bad_request(
                "the PNG is truncated (a chunk runs past the end of the file)",
            ));
        };
        let data = &bytes[data_start..crc_start];

        if dims.is_none() {
            if chunk_type != b"IHDR" || length != 13 {
                return Err(ApiError::bad_request(
                    "the PNG header (IHDR) is missing or malformed",
                ));
            }
            let stored_crc =
                u32::from_be_bytes([crc_bytes[0], crc_bytes[1], crc_bytes[2], crc_bytes[3]]);
            if crc32(&bytes[pos + 4..crc_start]) != stored_crc {
                return Err(ApiError::bad_request(
                    "the PNG header (IHDR) is corrupt (CRC mismatch)",
                ));
            }
            let width = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
            let height = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
            let (bit_depth, color_type) = (data[8], data[9]);
            let (compression, filter, interlace) = (data[10], data[11], data[12]);
            let legal_depth = match color_type {
                0 => matches!(bit_depth, 1 | 2 | 4 | 8 | 16),
                3 => matches!(bit_depth, 1 | 2 | 4 | 8),
                2 | 4 | 6 => matches!(bit_depth, 8 | 16),
                _ => false,
            };
            if width == 0
                || height == 0
                || width > i32::MAX as u32
                || height > i32::MAX as u32
                || !legal_depth
                || compression != 0
                || filter != 0
                || interlace > 1
            {
                return Err(ApiError::bad_request(format!(
                    "the PNG header (IHDR) is invalid ({width}x{height}, bit depth {bit_depth}, \
                     colour type {color_type})"
                )));
            }
            dims = Some((width, height));
        } else {
            match chunk_type {
                b"IHDR" => {
                    return Err(ApiError::bad_request("the PNG has two IHDR chunks"));
                }
                b"IDAT" => has_image_data = true,
                b"IEND" => break,
                _ => {}
            }
        }
        pos = crc_start + 4;
    }
    if !has_image_data {
        return Err(ApiError::bad_request("the PNG has no image data (IDAT)"));
    }
    dims.ok_or_else(|| ApiError::bad_request("the PNG header (IHDR) is missing or malformed"))
}

/// CRC-32 (ISO-HDLC, the one PNG uses), bit by bit: only the 17 IHDR bytes go through it.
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

/// Decodes `sheet_png_base64`: standard alphabet, padding optional, whitespace ignored, and an
/// optional `data:image/png;base64,` prefix (what `FileReader.readAsDataURL` produces).
pub fn decode_sheet_base64(raw: &str) -> Result<Vec<u8>, ApiError> {
    let trimmed = raw.trim();
    let payload = match trimmed.strip_prefix("data:") {
        Some(rest) => match rest.split_once(',') {
            Some((meta, data)) if meta.ends_with(";base64") => data,
            _ => {
                return Err(ApiError::bad_request(
                    "sheet_png_base64: a data URL must be base64 (data:image/png;base64,...)",
                ));
            }
        },
        None => trimmed,
    };
    // Base64 of the largest allowed sheet, plus room for line breaks: refuse bigger input before
    // decoding it.
    let max_encoded = GAME_SHEET_MAX_BYTES.div_ceil(3) * 4;
    if payload.len() > max_encoded + max_encoded / 38 + 16 {
        return Err(too_big(payload.len() / 4 * 3));
    }
    let compact: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if compact.is_empty() {
        return Err(ApiError::bad_request("sheet_png_base64 is empty"));
    }
    let engine = base64::engine::GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        base64::engine::GeneralPurposeConfig::new()
            .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
    );
    engine
        .decode(compact.as_bytes())
        .map_err(|e| ApiError::bad_request(format!("sheet_png_base64 is not valid base64: {e}")))
}

fn too_big(bytes: usize) -> ApiError {
    ApiError::bad_request(format!(
        "the sheet is {:.1} KB; the limit is {} KB",
        bytes as f64 / 1024.0,
        GAME_SHEET_MAX_BYTES / 1024
    ))
}

/// Checks a sheet against the rules: at most 256 KB, a PNG, exactly 3 rows of 32 px frames
/// (96 px tall), a width that is a multiple of 32 px, from 1 to 32 frames.
pub fn validate_sheet(png: Vec<u8>) -> Result<ValidSheet, ApiError> {
    if png.len() > GAME_SHEET_MAX_BYTES {
        return Err(too_big(png.len()));
    }
    let (width, height) = png_dimensions(&png)?;
    let (width, height) = (width as i32, height as i32);
    let expected_height = GAME_FRAME_SIZE * GAME_SHEET_ROWS;
    if height != expected_height {
        return Err(ApiError::bad_request(format!(
            "the sheet must be {expected_height} px tall (3 rows of {GAME_FRAME_SIZE} px frames: \
             idle, hurt, death), got {height} px"
        )));
    }
    if width % GAME_FRAME_SIZE != 0 {
        return Err(ApiError::bad_request(format!(
            "the sheet width must be a multiple of {GAME_FRAME_SIZE} px (whole frames), got {width} px"
        )));
    }
    let max_width = GAME_FRAME_SIZE * GAME_SHEET_MAX_COLUMNS;
    if width > max_width {
        return Err(ApiError::bad_request(format!(
            "the sheet is {width} px wide; at most {GAME_SHEET_MAX_COLUMNS} frames ({max_width} px) \
             are allowed"
        )));
    }
    Ok(ValidSheet { png, width, height })
}

/// Each animation must use a row of the sheet (0-2), 1 frame up to the sheet's width in frames,
/// and 1-30 fps.
pub fn validate_animations(animations: &GameAnimations, sheet_width: i32) -> Result<(), ApiError> {
    let columns = sheet_width / GAME_FRAME_SIZE;
    for (name, anim) in animations.named() {
        if !(0..GAME_SHEET_ROWS).contains(&anim.row) {
            return Err(ApiError::bad_request(format!(
                "animation '{name}': row must be 0 to {}, got {}",
                GAME_SHEET_ROWS - 1,
                anim.row
            )));
        }
        if anim.frames < 1 {
            return Err(ApiError::bad_request(format!(
                "animation '{name}' needs at least 1 frame, got {}",
                anim.frames
            )));
        }
        if anim.frames > columns {
            return Err(ApiError::bad_request(format!(
                "animation '{name}' has {} frames but the sheet is only {columns} frames \
                 ({sheet_width} px) wide",
                anim.frames
            )));
        }
        if !GAME_ANIMATION_FPS_RANGE.contains(&anim.fps) {
            return Err(ApiError::bad_request(format!(
                "animation '{name}': fps must be {} to {}, got {}",
                GAME_ANIMATION_FPS_RANGE.start(),
                GAME_ANIMATION_FPS_RANGE.end(),
                anim.fps
            )));
        }
    }
    Ok(())
}

/// The trimmed name, 1 to 60 characters.
pub fn validate_name(name: &str) -> Result<String, ApiError> {
    let trimmed = name.trim();
    let chars = trimmed.chars().count();
    if chars == 0 || chars > GAME_ASSET_NAME_MAX_CHARS {
        return Err(ApiError::bad_request(format!(
            "name must be 1 to {GAME_ASSET_NAME_MAX_CHARS} characters, got {chars}"
        )));
    }
    Ok(trimmed.to_string())
}

/// Every column but the PNG bytes.
macro_rules! asset_columns {
    () => {
        "id, kind, key, name, built_in, placeholder, enabled, energy, tier, frame_width, \
         frame_height, animations, sheet_width, sheet_height, created_at, updated_at"
    };
}

#[derive(sqlx::FromRow)]
struct GameAssetRow {
    id: Uuid,
    kind: GameAssetKind,
    key: Option<String>,
    name: String,
    built_in: bool,
    placeholder: bool,
    enabled: bool,
    energy: GameAssetEnergy,
    tier: GameAssetTier,
    frame_width: i32,
    frame_height: i32,
    animations: Json<GameAnimations>,
    sheet_width: i32,
    sheet_height: i32,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl From<GameAssetRow> for GameAsset {
    fn from(row: GameAssetRow) -> Self {
        GameAsset {
            sheet_url: format!(
                "/api/game/assets/{}/sheet.png?v={}",
                row.id,
                row.updated_at.timestamp_millis()
            ),
            id: row.id,
            kind: row.kind,
            key: row.key,
            name: row.name,
            built_in: row.built_in,
            placeholder: row.placeholder,
            enabled: row.enabled,
            energy: row.energy,
            tier: row.tier,
            frame_width: row.frame_width,
            frame_height: row.frame_height,
            animations: row.animations.0,
            sheet_width: row.sheet_width,
            sheet_height: row.sheet_height,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

fn asset_not_found(id: Uuid) -> ApiError {
    ApiError::not_found(format!("Game asset '{id}' not found"))
}

impl IntelligenceService {
    /// Every monster (enabled or not): built-ins first, then by name. Character looks
    /// (`knight`, `visitor`) live in the gallery (`gallery.rs`).
    pub async fn list_game_assets(
        &self,
        kind: Option<GameAssetKind>,
    ) -> Result<Vec<GameAsset>, ApiError> {
        let rows = sqlx::query_as::<_, GameAssetRow>(concat!(
            "SELECT ",
            asset_columns!(),
            " FROM game_assets WHERE kind = 'monster' AND ($1::text IS NULL OR kind = $1) \
             ORDER BY built_in DESC, lower(name), name, created_at, id"
        ))
        .bind(kind.map(GameAssetKind::as_str))
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(GameAsset::from).collect())
    }

    pub async fn get_game_asset(&self, id: Uuid) -> Result<GameAsset, ApiError> {
        sqlx::query_as::<_, GameAssetRow>(concat!(
            "SELECT ",
            asset_columns!(),
            " FROM game_assets WHERE id = $1 AND kind = 'monster'"
        ))
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .map(GameAsset::from)
        .ok_or_else(|| asset_not_found(id))
    }

    /// The PNG bytes of an asset's sheet (any kind: monsters and gallery characters).
    pub async fn game_asset_sheet(&self, id: Uuid) -> Result<GameAssetSheet, ApiError> {
        let (png, updated_at): (Vec<u8>, DateTime<Utc>) =
            sqlx::query_as("SELECT sheet_png, updated_at FROM game_assets WHERE id = $1")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?
                .ok_or_else(|| asset_not_found(id))?;
        Ok(GameAssetSheet { png, updated_at })
    }

    /// A user asset (no key, not built-in, not a placeholder).
    pub async fn create_game_asset(
        &self,
        req: CreateGameAssetRequest,
    ) -> Result<GameAsset, ApiError> {
        let name = validate_name(&req.name)?;
        let sheet = validate_sheet(decode_sheet_base64(&req.sheet_png_base64)?)?;
        let animations = match &req.animations {
            Some(patch) => GameAnimations::default().merged(patch),
            None => GameAnimations::default(),
        };
        validate_animations(&animations, sheet.width)?;

        let row = sqlx::query_as::<_, GameAssetRow>(concat!(
            "INSERT INTO game_assets (id, kind, key, name, built_in, placeholder, enabled, energy, \
             tier, frame_width, frame_height, animations, sheet_png, sheet_width, sheet_height) \
             VALUES ($1, $2, NULL, $3, FALSE, FALSE, $4, $5, $6, $7, $7, $8, $9, $10, $11) \
             RETURNING ",
            asset_columns!()
        ))
        .bind(new_uuid_v7())
        .bind(req.kind)
        .bind(&name)
        .bind(req.enabled.unwrap_or(true))
        .bind(req.energy)
        .bind(req.tier)
        .bind(GAME_FRAME_SIZE)
        .bind(Json(animations))
        .bind(&sheet.png)
        .bind(sheet.width)
        .bind(sheet.height)
        .fetch_one(&self.pool)
        .await?;
        Ok(row.into())
    }

    /// Changes any subset of name, energy, tier, enabled, animations and sheet. A new sheet clears
    /// `placeholder`; the animations (merged over the current ones) must fit the resulting sheet.
    pub async fn update_game_asset(
        &self,
        id: Uuid,
        req: UpdateGameAssetRequest,
    ) -> Result<GameAsset, ApiError> {
        // Decode and check the new sheet before taking the row lock.
        let sheet = match req.sheet_png_base64.as_deref() {
            Some(raw) => Some(validate_sheet(decode_sheet_base64(raw)?)?),
            None => None,
        };
        let name = req.name.as_deref().map(validate_name).transpose()?;

        let mut tx = self.pool.begin().await?;
        let current = sqlx::query_as::<_, GameAssetRow>(concat!(
            "SELECT ",
            asset_columns!(),
            " FROM game_assets WHERE id = $1 AND kind = 'monster' FOR UPDATE"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| asset_not_found(id))?;

        let animations = match &req.animations {
            Some(patch) => current.animations.0.merged(patch),
            None => current.animations.0,
        };
        let sheet_width = sheet.as_ref().map_or(current.sheet_width, |s| s.width);
        validate_animations(&animations, sheet_width)?;

        let row = sqlx::query_as::<_, GameAssetRow>(concat!(
            "UPDATE game_assets SET name = $2, energy = $3, tier = $4, enabled = $5, \
             animations = $6, \
             sheet_png = COALESCE($7, sheet_png), \
             sheet_width = COALESCE($8, sheet_width), \
             sheet_height = COALESCE($9, sheet_height), \
             placeholder = placeholder AND $7::bytea IS NULL, \
             updated_at = NOW() \
             WHERE id = $1 RETURNING ",
            asset_columns!()
        ))
        .bind(id)
        .bind(name.unwrap_or(current.name))
        .bind(req.energy.unwrap_or(current.energy))
        .bind(req.tier.unwrap_or(current.tier))
        .bind(req.enabled.unwrap_or(current.enabled))
        .bind(Json(animations))
        .bind(sheet.as_ref().map(|s| s.png.as_slice()))
        .bind(sheet.as_ref().map(|s| s.width))
        .bind(sheet.as_ref().map(|s| s.height))
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(row.into())
    }

    /// Deletes a user asset; built-ins answer 409 (disable them or replace their art instead).
    pub async fn delete_game_asset(&self, id: Uuid) -> Result<(), ApiError> {
        let found: Option<(bool, Option<String>, String)> =
            sqlx::query_as(
                "SELECT built_in, key, name FROM game_assets WHERE id = $1 AND kind = 'monster'",
            )
                .bind(id)
                .fetch_optional(&self.pool)
                .await?;
        match found {
            None => Err(asset_not_found(id)),
            Some((true, key, name)) => Err(ApiError::conflict(format!(
                "'{name}' is a built-in monster ({}) and can't be deleted: disable it or replace \
                 its art instead",
                key.unwrap_or_default()
            ))),
            Some((false, _, _)) => {
                let res = sqlx::query(
                    "DELETE FROM game_assets WHERE id = $1 AND NOT built_in AND kind = 'monster'",
                )
                    .bind(id)
                    .execute(&self.pool)
                    .await?;
                if res.rows_affected() == 0 {
                    return Err(asset_not_found(id));
                }
                Ok(())
            }
        }
    }

    /// Inserts each built-in monster whose key is missing (placeholder art, default animations);
    /// an existing row is never touched, so operator edits survive restarts. Returns how many
    /// rows were inserted.
    pub async fn seed_builtin_game_assets(&self) -> Result<u64, ApiError> {
        let mut inserted = 0;
        let mut invalid = Vec::new();
        for monster in BUILTIN_MONSTERS {
            let animations = GameAnimations::default();
            let sheet = match validate_sheet(monster.png.to_vec())
                .and_then(|s| validate_animations(&animations, s.width).map(|()| s))
            {
                Ok(sheet) => sheet,
                Err(e) => {
                    invalid.push(format!("{}: {}", monster.key, e.message()));
                    continue;
                }
            };
            let res = sqlx::query(
                "INSERT INTO game_assets (id, kind, key, name, built_in, placeholder, enabled, \
                 energy, tier, frame_width, frame_height, animations, sheet_png, sheet_width, \
                 sheet_height) \
                 VALUES ($1, $2, $3, $4, TRUE, TRUE, TRUE, $5, $6, $7, $7, $8, $9, $10, $11) \
                 ON CONFLICT (key) DO NOTHING",
            )
            .bind(new_uuid_v7())
            .bind(GameAssetKind::Monster)
            .bind(monster.key)
            .bind(monster.name)
            .bind(monster.energy)
            .bind(monster.tier)
            .bind(GAME_FRAME_SIZE)
            .bind(Json(animations))
            .bind(&sheet.png)
            .bind(sheet.width)
            .bind(sheet.height)
            .execute(&self.pool)
            .await?;
            inserted += res.rows_affected();
        }
        if !invalid.is_empty() {
            return Err(ApiError::internal(format!(
                "built-in monster sheets failed validation: {}",
                invalid.join("; ")
            )));
        }
        Ok(inserted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hermes_domain::{GameAnimationPatch, GameAnimationsPatch};

    /// A real PNG: 1-bit greyscale (tiny at any width), stored deflate, optional `tEXt` padding.
    fn png(width: u32, height: u32, pad: usize) -> Vec<u8> {
        fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
            out.extend((data.len() as u32).to_be_bytes());
            let start = out.len();
            out.extend(kind);
            out.extend(data);
            let crc = crc32(&out[start..]);
            out.extend(crc.to_be_bytes());
        }
        let row = 1 + width.div_ceil(8) as usize;
        let raw = vec![0u8; row * height as usize];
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

        let mut out = PNG_SIGNATURE.to_vec();
        let mut ihdr = width.to_be_bytes().to_vec();
        ihdr.extend(height.to_be_bytes());
        ihdr.extend([1, 0, 0, 0, 0]);
        chunk(&mut out, b"IHDR", &ihdr);
        if pad > 0 {
            chunk(&mut out, b"tEXt", &vec![b'x'; pad]);
        }
        chunk(&mut out, b"IDAT", &z);
        chunk(&mut out, b"IEND", &[]);
        out
    }

    fn message(err: ApiError) -> String {
        assert_eq!(err.status_code(), 400, "{err}");
        err.message().to_string()
    }

    #[test]
    fn crc32_matches_the_png_reference_value() {
        // CRC of the IEND chunk type, present at the end of every PNG.
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
    }

    #[test]
    fn png_structure_is_checked_by_hand() {
        assert_eq!(png_dimensions(&png(128, 96, 0)).unwrap(), (128, 96));

        let mut bad_sig = png(128, 96, 0);
        bad_sig[1] = b'X';
        assert!(message(png_dimensions(&bad_sig).unwrap_err()).contains("signature"));
        assert!(message(png_dimensions(b"GIF89a").unwrap_err()).contains("signature"));

        let mut bad_crc = png(128, 96, 0);
        bad_crc[20] ^= 0xFF; // inside IHDR's data
        assert!(message(png_dimensions(&bad_crc).unwrap_err()).contains("CRC"));

        let full = png(128, 96, 0);
        let truncated = &full[..full.len() - 12]; // IEND cut off
        assert!(message(png_dimensions(truncated).unwrap_err()).contains("truncated"));
        assert!(message(png_dimensions(&full[..40]).unwrap_err()).contains("truncated"));
        assert!(message(png_dimensions(&PNG_SIGNATURE).unwrap_err()).contains("truncated"));

        // IHDR must come first.
        let mut no_ihdr = PNG_SIGNATURE.to_vec();
        no_ihdr.extend(&full[33..]);
        assert!(message(png_dimensions(&no_ihdr).unwrap_err()).contains("IHDR"));

        // An illegal bit depth / colour type pair (16-bit palette), CRC recomputed.
        let mut bad_depth = png(128, 96, 0);
        bad_depth[24] = 16;
        bad_depth[25] = 3;
        let crc = crc32(&bad_depth[12..29]);
        bad_depth[29..33].copy_from_slice(&crc.to_be_bytes());
        assert!(message(png_dimensions(&bad_depth).unwrap_err()).contains("invalid"));
    }

    #[test]
    fn sheets_follow_the_dimension_and_size_rules() {
        let ok = validate_sheet(png(128, 96, 0)).unwrap();
        assert_eq!((ok.width, ok.height), (128, 96));
        assert!(validate_sheet(png(32, 96, 0)).is_ok());
        assert!(validate_sheet(png(1024, 96, 0)).is_ok());

        assert!(message(validate_sheet(png(128, 64, 0)).unwrap_err()).contains("96 px tall"));
        assert!(message(validate_sheet(png(128, 128, 0)).unwrap_err()).contains("96 px tall"));
        assert!(message(validate_sheet(png(100, 96, 0)).unwrap_err()).contains("multiple of 32"));
        assert!(message(validate_sheet(png(1056, 96, 0)).unwrap_err()).contains("at most 32"));

        let at_limit = png(128, 96, 0);
        let pad = GAME_SHEET_MAX_BYTES - at_limit.len() - 12;
        assert_eq!(png(128, 96, pad).len(), GAME_SHEET_MAX_BYTES);
        assert!(validate_sheet(png(128, 96, pad)).is_ok());
        let err = message(validate_sheet(png(128, 96, pad + 1)).unwrap_err());
        assert!(err.contains("limit is 256 KB"), "{err}");
    }

    #[test]
    fn animations_must_fit_the_sheet() {
        let defaults = GameAnimations::default();
        assert!(validate_animations(&defaults, 128).is_ok());
        let err = message(validate_animations(&defaults, 96).unwrap_err());
        assert!(
            err.contains("'idle' has 4 frames") && err.contains("3 frames"),
            "{err}"
        );

        let patch = |p: GameAnimationPatch| GameAnimationsPatch {
            hurt: Some(p),
            ..Default::default()
        };
        let zero = defaults.merged(&patch(GameAnimationPatch {
            frames: Some(0),
            ..Default::default()
        }));
        assert!(message(validate_animations(&zero, 128).unwrap_err()).contains("at least 1 frame"));
        for fps in [0, 31] {
            let anims = defaults.merged(&patch(GameAnimationPatch {
                fps: Some(fps),
                ..Default::default()
            }));
            assert!(
                message(validate_animations(&anims, 128).unwrap_err())
                    .contains("fps must be 1 to 30")
            );
        }
        let row = defaults.merged(&patch(GameAnimationPatch {
            row: Some(3),
            ..Default::default()
        }));
        assert!(
            message(validate_animations(&row, 128).unwrap_err()).contains("row must be 0 to 2")
        );

        // A partial patch keeps the other fields and animations.
        let merged = defaults.merged(&patch(GameAnimationPatch {
            frames: Some(3),
            ..Default::default()
        }));
        assert_eq!(merged.hurt.frames, 3);
        assert_eq!(merged.hurt.fps, 8);
        assert_eq!(merged.idle, defaults.idle);
    }

    #[test]
    fn names_and_base64_input() {
        assert_eq!(validate_name("  Slime King ").unwrap(), "Slime King");
        assert!(validate_name("   ").is_err());
        assert!(validate_name(&"é".repeat(60)).is_ok());
        assert!(validate_name(&"é".repeat(61)).is_err());

        let bytes = png(64, 96, 0);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert_eq!(decode_sheet_base64(&b64).unwrap(), bytes);
        assert_eq!(
            decode_sheet_base64(&format!("data:image/png;base64,{b64}")).unwrap(),
            bytes
        );
        let wrapped: String = b64
            .as_bytes()
            .chunks(76)
            .map(|c| format!("{}\n", std::str::from_utf8(c).unwrap()))
            .collect();
        assert_eq!(decode_sheet_base64(&wrapped).unwrap(), bytes);
        assert_eq!(
            decode_sheet_base64(b64.trim_end_matches('=')).unwrap(),
            bytes
        );
        assert!(message(decode_sheet_base64("not base64!").unwrap_err()).contains("base64"));
        assert!(message(decode_sheet_base64("").unwrap_err()).contains("empty"));
        assert!(decode_sheet_base64("data:image/png,rawbytes").is_err());
        let huge = "A".repeat(400 * 1024);
        assert!(message(decode_sheet_base64(&huge).unwrap_err()).contains("limit is 256 KB"));
    }

    /// The bundled placeholder sheets (written by packages/ui/scripts/generate-sprites.mjs) must
    /// pass the same rules as uploads, with the default animations.
    #[test]
    fn builtin_sheets_are_valid() {
        let mut keys = std::collections::HashSet::new();
        for monster in BUILTIN_MONSTERS {
            assert!(keys.insert(monster.key));
            assert!(validate_name(monster.name).is_ok());
            let sheet = validate_sheet(monster.png.to_vec())
                .unwrap_or_else(|e| panic!("{}.png: {e}", monster.key));
            assert_eq!((sheet.width, sheet.height), (128, 96), "{}", monster.key);
            validate_animations(&GameAnimations::default(), sheet.width).unwrap();
        }
        assert_eq!(
            BUILTIN_MONSTERS.map(|m| m.key),
            ["slime", "imp", "golem", "crowned_brute"]
        );
    }
}
