//! AI monster generator for the top-bar game (`POST /api/game/generate`, intelligence service).
//!
//! Google's Gemini image model ("Nano Banana", `generateContent`) draws one original creature from
//! the operator's description (step `reference`), then the same creature in four poses from the
//! approved base image (step `pose`); the web pixelates the results into a 32×32 sprite sheet.
//! The operator's text is wrapped in server-side prompt templates (side view facing left, flat
//! magenta chroma-key background so white parts of a creature survive background removal, bold flat
//! shapes that survive pixelation).
//!
//! Configuration (unset and empty values are the same):
//! - `NANOBANANA_API`: the key. It stays on the server: it is never logged nor returned, and it is
//!   scrubbed from every error message (the provider's and the HTTP client's). Unset: 503.
//! - `NANOBANANA_MODEL` (default `gemini-2.5-flash-image`).
//! - `NANOBANANA_ENDPOINT`: a full `generateContent` URL replacing the default ones (`{model}` is
//!   substituted); the key is still sent as the `key` query parameter.
//! - `NANOBANANA_DAILY_LIMIT` (default 60): generations per process per UTC day; a failed
//!   generation gives its slot back.
//!
//! Without `NANOBANANA_ENDPOINT` every key goes to the Gemini API first (generativelanguage v1beta;
//! `AIza` AI Studio keys and `AQ.` keys limited to the Gemini API both work there), with the Vertex
//! AI publisher model (aiplatform v1, express mode) as the fallback: when the first endpoint refuses
//! the key or the model (HTTP 401, 403, 404, or a 400 about the key) the other one is tried once, and
//! the endpoint that answered is used first from then on.

use std::{
    fmt,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use base64::Engine;
use chrono::{NaiveDate, Utc};
use hermes_domain::{
    GAME_GENERATE_IMAGE_MAX_BYTES, GAME_GENERATE_PROMPT_MAX_CHARS, GameGeneratePose,
    GameGenerateStep, GenerateGameImageRequest, GenerateGameImageResponse,
};
use serde_json::{Value, json};

use crate::service::IntelligenceService;

pub const DEFAULT_NANOBANANA_MODEL: &str = "gemini-2.5-flash-image";
pub const DEFAULT_NANOBANANA_DAILY_LIMIT: u32 = 60;
/// Longest a generation may take (connect + the whole reply).
pub const GENERATE_TIMEOUT: Duration = Duration::from_secs(120);
pub const GENERATE_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

const GEMINI_API_MODELS: &str = "https://generativelanguage.googleapis.com/v1beta/models";
const VERTEX_EXPRESS_MODELS: &str = "https://aiplatform.googleapis.com/v1/publishers/google/models";
/// Largest provider reply read (a 1024 px PNG is about 2 MB of base64).
const MAX_UPSTREAM_REPLY_BYTES: usize = 32 * 1024 * 1024;
/// Longest provider text quoted in an error message, in characters.
const MAX_QUOTED_CHARS: usize = 300;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Standard alphabet, padding optional.
const BASE64_LENIENT: base64::engine::GeneralPurpose = base64::engine::GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    base64::engine::GeneralPurposeConfig::new()
        .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
);

/// The generator's settings (`NANOBANANA_*`). `Debug` never shows the key.
#[derive(Clone, PartialEq, Eq)]
pub struct MonsterGenConfig {
    pub api_key: Option<String>,
    pub model: String,
    pub endpoint: Option<String>,
    pub daily_limit: u32,
}

impl Default for MonsterGenConfig {
    /// Not configured (no key), default model and limit.
    fn default() -> Self {
        Self {
            api_key: None,
            model: DEFAULT_NANOBANANA_MODEL.to_string(),
            endpoint: None,
            daily_limit: DEFAULT_NANOBANANA_DAILY_LIMIT,
        }
    }
}

impl fmt::Debug for MonsterGenConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MonsterGenConfig")
            .field("api_key", &self.api_key.as_ref().map(|_| "[redacted]"))
            .field("model", &self.model)
            .field("endpoint", &self.endpoint)
            .field("daily_limit", &self.daily_limit)
            .finish()
    }
}

impl MonsterGenConfig {
    pub fn from_env() -> Self {
        Self::from_lookup(hermes_kit::config::env_trimmed)
    }

    /// The settings from `lookup` (an environment): values are trimmed, empty ones are unset, and
    /// a daily limit that isn't a whole number falls back to the default.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Self {
        let get = |key: &str| {
            lookup(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let daily_limit = match get("NANOBANANA_DAILY_LIMIT") {
            None => DEFAULT_NANOBANANA_DAILY_LIMIT,
            Some(raw) => raw.parse().unwrap_or_else(|_| {
                tracing::warn!(
                    "NANOBANANA_DAILY_LIMIT={raw:?} is not a whole number; using \
                     {DEFAULT_NANOBANANA_DAILY_LIMIT}"
                );
                DEFAULT_NANOBANANA_DAILY_LIMIT
            }),
        };
        Self {
            api_key: get("NANOBANANA_API"),
            model: get("NANOBANANA_MODEL").unwrap_or_else(|| DEFAULT_NANOBANANA_MODEL.to_string()),
            endpoint: get("NANOBANANA_ENDPOINT"),
            daily_limit,
        }
    }

    pub fn is_configured(&self) -> bool {
        self.api_key.is_some()
    }

    /// The first `generateContent` URL tried, without the key (`None` when no key is set).
    pub fn endpoint_url(&self) -> Option<String> {
        self.endpoint_urls().into_iter().next()
    }

    /// The `generateContent` URLs to try, in order, without the key: `NANOBANANA_ENDPOINT` alone,
    /// else the Gemini API and then Vertex AI (express mode). Empty without a key.
    pub fn endpoint_urls(&self) -> Vec<String> {
        let Some(key) = self.api_key.as_deref() else {
            return Vec::new();
        };
        let first = generate_content_url(key, &self.model, self.endpoint.as_deref());
        if self.endpoint.is_some() {
            return vec![first];
        }
        vec![first, format!("{VERTEX_EXPRESS_MODELS}/{}:generateContent", self.model)]
    }
}

/// The first `generateContent` URL for `model`: `endpoint_override` with `{model}` substituted,
/// else the Gemini API for any key (Vertex AI is the fallback, see `endpoint_urls`). The key itself
/// is never part of it (it goes in the `key` query parameter when sending).
pub fn generate_content_url(_api_key: &str, model: &str, endpoint_override: Option<&str>) -> String {
    match endpoint_override {
        Some(url) => url.replace("{model}", model),
        None => format!("{GEMINI_API_MODELS}/{model}:generateContent"),
    }
}

/// Why a generation failed, with its HTTP status and `error` code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GenerateError {
    /// 400 `bad_request`: the request is invalid.
    BadRequest(String),
    /// 503 `not_configured`: `NANOBANANA_API` is unset.
    NotConfigured,
    /// 429 `daily_limit`: this process used up today's generations.
    DailyLimit { limit: u32, retry_after_secs: u64 },
    /// 502 `upstream`: the provider failed or returned no image (the message never has the key).
    Upstream(String),
}

impl GenerateError {
    pub fn status_code(&self) -> u16 {
        match self {
            Self::BadRequest(_) => 400,
            Self::DailyLimit { .. } => 429,
            Self::Upstream(_) => 502,
            Self::NotConfigured => 503,
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::BadRequest(_) => "bad_request",
            Self::NotConfigured => "not_configured",
            Self::DailyLimit { .. } => "daily_limit",
            Self::Upstream(_) => "upstream",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::BadRequest(m) | Self::Upstream(m) => m.clone(),
            Self::NotConfigured => "AI generation is not configured: set NANOBANANA_API in the \
                                    server's environment (the root .env)"
                .to_string(),
            Self::DailyLimit { limit, .. } => format!(
                "the daily limit of {limit} AI generations (NANOBANANA_DAILY_LIMIT) is used up; \
                 it resets at 00:00 UTC"
            ),
        }
    }
}

impl fmt::Display for GenerateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.message())
    }
}

impl std::error::Error for GenerateError {}

fn bad_request(msg: impl Into<String>) -> GenerateError {
    GenerateError::BadRequest(msg.into())
}

/// A decoded input image (PNG or JPEG).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InputImage {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// `image/png` or `image/jpeg` from the file's first bytes.
fn sniff_input_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&PNG_SIGNATURE) {
        Some("image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else {
        None
    }
}

/// Decodes the base64 image of `field`: whitespace ignored, padding optional, an optional
/// `data:<mime>;base64,` prefix; at most 4 MB decoded; a PNG or a JPEG (by its signature).
pub fn decode_input_image(field: &str, raw: &str) -> Result<InputImage, GenerateError> {
    let trimmed = raw.trim();
    let payload = match trimmed.strip_prefix("data:") {
        Some(rest) => match rest.split_once(',') {
            Some((meta, data)) if meta.ends_with(";base64") => data,
            _ => {
                return Err(bad_request(format!(
                    "{field}: a data URL must be base64 (data:image/png;base64,...)"
                )));
            }
        },
        None => trimmed,
    };
    let too_big = |bytes: usize| {
        bad_request(format!(
            "{field}: the image is {:.1} MB; the limit is {} MB",
            bytes as f64 / (1024.0 * 1024.0),
            GAME_GENERATE_IMAGE_MAX_BYTES / (1024 * 1024)
        ))
    };
    // Refuse what can't fit before decoding it (base64 of the largest image, plus line breaks).
    let max_encoded = GAME_GENERATE_IMAGE_MAX_BYTES.div_ceil(3) * 4;
    if payload.len() > max_encoded + max_encoded / 38 + 16 {
        return Err(too_big(payload.len() / 4 * 3));
    }
    let compact: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if compact.is_empty() {
        return Err(bad_request(format!("{field} is empty")));
    }
    let bytes = BASE64_LENIENT
        .decode(compact.as_bytes())
        .map_err(|e| bad_request(format!("{field} is not valid base64: {e}")))?;
    if bytes.len() > GAME_GENERATE_IMAGE_MAX_BYTES {
        return Err(too_big(bytes.len()));
    }
    let mime = sniff_input_mime(&bytes)
        .ok_or_else(|| bad_request(format!("{field} must be a PNG or JPEG image")))?;
    Ok(InputImage { mime, bytes })
}

/// An image the server already holds (a stored AI image) as an attachment; `None` unless it is a
/// PNG or a JPEG.
pub fn input_image(bytes: Vec<u8>) -> Option<InputImage> {
    sniff_input_mime(&bytes).map(|mime| InputImage { mime, bytes })
}

/// The look every generated image must have, appended to every prompt.
const STYLE_RULES: &str = "Show the full body in side view, facing LEFT (looking toward the left \
edge of the image), centered with a small margin, on a plain flat solid magenta (#FF00FF) \
background, a chroma-key color: use no magenta or pink anywhere on the creature itself. No text, \
no letters, no border, no scenery, no shadow on the ground. Use bold, simple shapes, a dark outline \
and a few flat colors (no gradients, no fine texture), so it still reads when shrunk to a 32x32 \
pixel sprite.";

/// The operator's text, trimmed, without a trailing period (the template adds its own).
fn clean_text(text: &str) -> &str {
    text.trim().trim_end_matches('.').trim_end()
}

/// The `reference` prompt: one original creature from the description and/or the attached image.
pub fn reference_prompt(description: Option<&str>, has_image: bool) -> String {
    let subject = match (description.map(clean_text), has_image) {
        (Some(desc), true) => format!(
            "Base its design on the creature in the attached image, following this \
             description: {desc}."
        ),
        (Some(desc), false) => format!("The creature: {desc}."),
        (None, true) => "Base its design on the creature in the attached image.".to_string(),
        (None, false) => "Invent its design.".to_string(),
    };
    format!(
        "Draw one original creature: a monster for a retro pixel-art game. {subject} {STYLE_RULES}"
    )
}

/// What the creature does in `pose`.
fn pose_direction(pose: GameGeneratePose) -> &'static str {
    match pose {
        GameGeneratePose::IdleAlt => {
            "in the second frame of its idle animation: breathing in, the body slightly squashed \
             (a little shorter and wider), feet in the same place"
        }
        GameGeneratePose::Hurt => {
            "getting hit: recoiling and flinching back to the right, away from an attacker on the \
             left, with a pained expression, still facing left"
        }
        GameGeneratePose::DeathFall => {
            "defeated and collapsing: knocked off balance and falling over, halfway to the ground"
        }
        GameGeneratePose::DeathDown => {
            "lying defeated on the ground: knocked out, flat on the ground, eyes closed"
        }
    }
}

/// A `pose` prompt: the SAME creature as the attached base image, in `pose`.
pub fn pose_prompt(pose: GameGeneratePose, extra: Option<&str>) -> String {
    let mut prompt = format!(
        "The attached image shows a creature from a retro pixel-art game. Draw the SAME creature \
         (the same colors, proportions, outline and details, the same size in the frame) {}. \
         {STYLE_RULES}",
        pose_direction(pose)
    );
    if let Some(extra) = extra.map(clean_text).filter(|t| !t.is_empty()) {
        prompt.push_str(&format!(" Also: {extra}."));
    }
    prompt
}

/// A checked request: the prompt to send and the image attached to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GenerationPlan {
    pub step: GameGenerateStep,
    pub pose: Option<GameGeneratePose>,
    pub prompt: String,
    pub image: Option<InputImage>,
}

/// Validates `req` and builds its prompt: `reference` needs a prompt and/or a reference image;
/// `pose` needs a pose and the base image; text is at most 1000 characters.
pub fn plan_generation(req: &GenerateGameImageRequest) -> Result<GenerationPlan, GenerateError> {
    let text = req
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty());
    if let Some(text) = text {
        let chars = text.chars().count();
        if chars > GAME_GENERATE_PROMPT_MAX_CHARS {
            return Err(bad_request(format!(
                "prompt is {chars} characters; the limit is {GAME_GENERATE_PROMPT_MAX_CHARS}"
            )));
        }
    }
    let present = |raw: &Option<String>| {
        raw.as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
    };
    match req.step {
        GameGenerateStep::Reference => {
            let image = present(&req.reference_png_base64)
                .map(|raw| decode_input_image("reference_png_base64", &raw))
                .transpose()?;
            if text.is_none() && image.is_none() {
                return Err(bad_request(
                    "step \"reference\" needs a prompt (describe the monster) and/or \
                     reference_png_base64 (an image to start from)",
                ));
            }
            Ok(GenerationPlan {
                step: req.step,
                pose: None,
                prompt: reference_prompt(text, image.is_some()),
                image,
            })
        }
        GameGenerateStep::Pose => {
            let pose = req.pose.ok_or_else(|| {
                bad_request("step \"pose\" needs a pose: idle_alt, hurt, death_fall or death_down")
            })?;
            let raw = present(&req.base_png_base64).ok_or_else(|| {
                bad_request("step \"pose\" needs base_png_base64 (the approved base image)")
            })?;
            let image = decode_input_image("base_png_base64", &raw)?;
            Ok(GenerationPlan {
                step: req.step,
                pose: Some(pose),
                prompt: pose_prompt(pose, text),
                image: Some(image),
            })
        }
    }
}

/// The `generateContent` body: one user turn with the text (and the image, inline), asking for an
/// image back. Field names are the proto JSON (lowerCamelCase) ones both APIs accept.
pub fn generate_content_body(prompt: &str, image: Option<&InputImage>) -> Value {
    let mut parts = vec![json!({ "text": prompt })];
    if let Some(image) = image {
        parts.push(json!({
            "inlineData": {
                "mimeType": image.mime,
                "data": base64::engine::general_purpose::STANDARD.encode(&image.bytes),
            }
        }));
    }
    json!({
        "contents": [{ "role": "user", "parts": parts }],
        "generationConfig": { "responseModalities": ["IMAGE", "TEXT"] },
    })
}

/// An image the provider returned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GeneratedImage {
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// `value[camel]`, or `value[snake]` (both spellings of a proto JSON field).
fn either<'a>(value: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    value.get(camel).or_else(|| value.get(snake))
}

/// `text` cut to [`MAX_QUOTED_CHARS`] characters.
fn quote(text: &str) -> String {
    let text = text.trim();
    if text.chars().count() <= MAX_QUOTED_CHARS {
        text.to_string()
    } else {
        let cut: String = text.chars().take(MAX_QUOTED_CHARS).collect();
        format!("{cut}…")
    }
}

/// The first image of `candidates[0].content.parts` (thought parts skipped), or why there is none
/// (block reason, finish reason, the model's text).
pub fn parse_generate_content_reply(body: &[u8]) -> Result<GeneratedImage, String> {
    let reply: Value = serde_json::from_slice(body).map_err(|_| {
        format!(
            "the image provider's reply is not JSON: {}",
            quote(&String::from_utf8_lossy(body))
        )
    })?;
    // Streamed replies are arrays of chunks.
    let reply = match reply {
        Value::Array(mut chunks) if !chunks.is_empty() => chunks.swap_remove(0),
        other => other,
    };
    let candidate = &reply["candidates"][0];
    let parts = candidate["content"]["parts"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut texts = Vec::new();
    for part in parts {
        if part["thought"].as_bool() == Some(true) {
            continue;
        }
        if let Some(inline) = either(part, "inlineData", "inline_data") {
            let mime = either(inline, "mimeType", "mime_type").and_then(Value::as_str);
            let data = inline["data"].as_str().unwrap_or_default();
            if data.is_empty() || mime.is_some_and(|m| !m.starts_with("image/")) {
                continue;
            }
            let compact: String = data.chars().filter(|c| !c.is_ascii_whitespace()).collect();
            let bytes = BASE64_LENIENT.decode(compact.as_bytes()).map_err(|e| {
                format!("the image provider returned an image that is not valid base64: {e}")
            })?;
            let mime = match mime {
                Some(m) => m.to_string(),
                None => sniff_input_mime(&bytes).unwrap_or("image/png").to_string(),
            };
            return Ok(GeneratedImage { mime, bytes });
        }
        if let Some(text) = part["text"]
            .as_str()
            .map(str::trim)
            .filter(|t| !t.is_empty())
        {
            texts.push(text);
        }
    }

    let mut why = Vec::new();
    if let Some(reason) = reply["promptFeedback"]["blockReason"].as_str() {
        why.push(format!("prompt blocked: {reason}"));
    }
    if let Some(reason) = candidate["finishReason"].as_str().filter(|r| *r != "STOP") {
        why.push(format!("finish reason {reason}"));
    }
    if let Some(message) = candidate["finishMessage"].as_str() {
        why.push(message.trim().to_string());
    }
    if candidate.is_null() && why.is_empty() {
        why.push("no candidates".to_string());
    }
    let mut message = "the model returned no image".to_string();
    if !why.is_empty() {
        message.push_str(&format!(" ({})", why.join("; ")));
    }
    if !texts.is_empty() {
        message.push_str(&format!(": {}", quote(&texts.join(" "))));
    }
    Err(message)
}

/// A provider error reply (`{"error": {"code", "message", "status"}}`) as one line.
pub fn upstream_error_message(status: u16, body: &[u8]) -> String {
    let parsed: Option<Value> = serde_json::from_slice(body).ok();
    let error = parsed.as_ref().map(|v| match v {
        Value::Array(chunks) => chunks.first().map_or(&Value::Null, |c| &c["error"]),
        other => &other["error"],
    });
    let status_name = error.and_then(|e| e["status"].as_str());
    let detail = match error.and_then(|e| e["message"].as_str()) {
        Some(message) => message.to_string(),
        None => {
            let text = String::from_utf8_lossy(body);
            let text = text.trim();
            // An HTML error page says nothing useful.
            if text.starts_with('<') {
                String::new()
            } else {
                text.to_string()
            }
        }
    };
    let mut message = format!("the image provider answered HTTP {status}");
    if let Some(name) = status_name {
        message.push_str(&format!(" {name}"));
    }
    if !detail.trim().is_empty() {
        message.push_str(&format!(": {}", quote(&detail)));
    }
    message
}

/// `text` without `secret` and without the value of any `key=` parameter (a URL echoed back).
pub fn scrub_secret(text: &str, secret: &str) -> String {
    let text = if secret.len() >= 4 {
        text.replace(secret, "[redacted]")
    } else {
        text.to_string()
    };
    let mut out = String::with_capacity(text.len());
    let mut rest = text.as_str();
    while let Some(at) = rest.find("key=") {
        out.push_str(&rest[..at + 4]);
        let tail = &rest[at + 4..];
        let end = tail
            .find(|c: char| c == '&' || c.is_whitespace() || "\"'<>),;".contains(c))
            .unwrap_or(tail.len());
        if end > 0 {
            out.push_str("[redacted]");
        }
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

/// A transport failure, without the URL (which carries the key).
fn describe_transport_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        return if err.is_connect() {
            format!(
                "could not connect to the image provider within {} s",
                GENERATE_CONNECT_TIMEOUT.as_secs()
            )
        } else {
            format!(
                "the image provider did not answer within {} s",
                GENERATE_TIMEOUT.as_secs()
            )
        };
    }
    let err = err.without_url();
    let mut message = format!("could not reach the image provider: {err}");
    let mut source = std::error::Error::source(&err);
    while let Some(cause) = source {
        message.push_str(&format!(": {cause}"));
        source = cause.source();
    }
    message
}

/// Generations used today; a new UTC day starts from zero.
#[derive(Debug, Default)]
struct DailyUsage {
    day: Option<NaiveDate>,
    used: u32,
}

impl DailyUsage {
    fn remaining(&self, today: NaiveDate, limit: u32) -> u32 {
        if self.day == Some(today) {
            limit.saturating_sub(self.used)
        } else {
            limit
        }
    }

    /// Takes a slot; the generations left after it, or `None` when the day's are used up.
    fn reserve(&mut self, today: NaiveDate, limit: u32) -> Option<u32> {
        if self.day != Some(today) {
            self.day = Some(today);
            self.used = 0;
        }
        if self.used >= limit {
            return None;
        }
        self.used += 1;
        Some(limit - self.used)
    }

    /// Gives back a slot taken on `day` (nothing if the day has changed since).
    fn release(&mut self, day: NaiveDate) {
        if self.day == Some(day) {
            self.used = self.used.saturating_sub(1);
        }
    }
}

fn seconds_until_next_utc_day() -> u64 {
    let now = Utc::now();
    let next = (now.date_naive() + chrono::Days::new(1))
        .and_hms_opt(0, 0, 0)
        .map(|t| t.and_utc());
    next.map_or(3600, |next| (next - now).num_seconds().max(1) as u64)
}

/// Whether a provider error says this endpoint won't take the key or doesn't serve the model
/// (401, 403, 404, or a 400 about the API key), rather than something wrong with the request:
/// then the other endpoint may still work.
pub fn endpoint_refused(status: u16, body: &[u8]) -> bool {
    match status {
        401 | 403 | 404 => true,
        400 => {
            let text = String::from_utf8_lossy(body);
            text.contains("API_KEY_INVALID") || text.contains("API key")
        }
        _ => false,
    }
}

/// `host[:port]` of `url`, for messages (never the query, which carries the key).
fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| {
            let host = u.host_str()?.to_string();
            Some(match u.port() {
                Some(port) => format!("{host}:{port}"),
                None => host,
            })
        })
        .unwrap_or_else(|| "the configured endpoint".to_string())
}

/// A failed `generateContent` call: its message (not scrubbed yet) and whether the endpoint
/// refused the key or the model (see [`endpoint_refused`]).
struct CallFailure {
    message: String,
    endpoint_refused: bool,
}

impl From<String> for CallFailure {
    fn from(message: String) -> Self {
        Self {
            message,
            endpoint_refused: false,
        }
    }
}

/// Calls the image model for `/api/game/generate` and counts the day's generations.
pub struct MonsterGenerator {
    config: MonsterGenConfig,
    /// [`MonsterGenConfig::endpoint_urls`].
    endpoints: Vec<String>,
    /// Index in `endpoints` of the one tried first: the last one that answered with an image.
    preferred: AtomicUsize,
    http: reqwest::Client,
    usage: Mutex<DailyUsage>,
}

impl fmt::Debug for MonsterGenerator {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MonsterGenerator")
            .field("config", &self.config)
            .field("endpoints", &self.endpoints)
            .finish_non_exhaustive()
    }
}

impl MonsterGenerator {
    pub fn new(config: MonsterGenConfig) -> Self {
        let endpoints = config.endpoint_urls();
        Self::with_endpoints(config, endpoints)
    }

    fn with_endpoints(config: MonsterGenConfig, endpoints: Vec<String>) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(GENERATE_CONNECT_TIMEOUT)
            .timeout(GENERATE_TIMEOUT)
            .build()
            .unwrap_or_default();
        Self {
            config,
            endpoints,
            preferred: AtomicUsize::new(0),
            http,
            usage: Mutex::new(DailyUsage::default()),
        }
    }

    pub fn from_env() -> Self {
        Self::new(MonsterGenConfig::from_env())
    }

    pub fn config(&self) -> &MonsterGenConfig {
        &self.config
    }

    /// The `generateContent` URL the next generation tries first (without the key).
    pub fn current_endpoint(&self) -> Option<&str> {
        let n = self.endpoints.len();
        (n > 0).then(|| self.endpoints[self.preferred.load(Ordering::Relaxed) % n].as_str())
    }

    fn usage(&self) -> MutexGuard<'_, DailyUsage> {
        self.usage.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Generations this process still allows today.
    pub fn remaining_today(&self) -> u32 {
        self.usage()
            .remaining(Utc::now().date_naive(), self.config.daily_limit)
    }

    /// Checks `req` (400), the configuration (503) and the daily limit (429), then asks the model
    /// for one image (502 when it fails or returns none; the slot is given back then). An endpoint
    /// that refuses the key or the model hands over to the next one, once.
    pub async fn generate(
        &self,
        req: &GenerateGameImageRequest,
    ) -> Result<GenerateGameImageResponse, GenerateError> {
        let plan = plan_generation(req)?;
        let what = match plan.pose {
            Some(pose) => format!("pose {}", pose.as_str()),
            None => "reference".to_string(),
        };
        let (image, remaining) = self
            .generate_image(&what, &plan.prompt, plan.image.as_ref())
            .await?;
        Ok(GenerateGameImageResponse {
            png_base64: base64::engine::general_purpose::STANDARD.encode(&image.bytes),
            mime: image.mime,
            model: self.config.model.clone(),
            step: plan.step,
            pose: plan.pose,
            remaining_today: remaining,
        })
    }

    /// One image from a prompt the server built (`/api/game/generate`, the character gallery),
    /// with an optional attached image: the configuration (503) and the daily limit (429, shared
    /// by every caller in this process) are checked first; a failure (502) gives its slot back.
    /// Returns the image and the generations left today. `what` names it in the logs.
    pub async fn generate_image(
        &self,
        what: &str,
        prompt: &str,
        image: Option<&InputImage>,
    ) -> Result<(GeneratedImage, u32), GenerateError> {
        let Some(key) = self
            .config
            .api_key
            .as_deref()
            .filter(|_| !self.endpoints.is_empty())
        else {
            return Err(GenerateError::NotConfigured);
        };
        let today = Utc::now().date_naive();
        let limit = self.config.daily_limit;
        let remaining =
            self.usage()
                .reserve(today, limit)
                .ok_or_else(|| GenerateError::DailyLimit {
                    limit,
                    retry_after_secs: seconds_until_next_utc_day(),
                })?;
        let started = Instant::now();
        let count = self.endpoints.len();
        let first = self.preferred.load(Ordering::Relaxed) % count;
        let mut failures: Vec<(String, String)> = Vec::new();
        for attempt in 0..count {
            let index = (first + attempt) % count;
            let url = &self.endpoints[index];
            match self.request_image(url, key, prompt, image).await {
                Ok(image) => {
                    if attempt > 0 {
                        self.preferred.store(index, Ordering::Relaxed);
                        tracing::info!(
                            "game generate: {} works with this key; it is tried first from now on",
                            host_of(url)
                        );
                    }
                    tracing::info!(
                        "game generate: {what} image ({}, {} KB) from {} via {} in {} ms; \
                         {remaining} generation(s) left today",
                        image.mime,
                        image.bytes.len() / 1024,
                        self.config.model,
                        host_of(url),
                        started.elapsed().as_millis()
                    );
                    return Ok((image, remaining));
                }
                Err(failure) => {
                    let message = scrub_secret(&failure.message, key);
                    let next = (attempt + 1 < count).then(|| &self.endpoints[(index + 1) % count]);
                    let hand_over = failure.endpoint_refused && next.is_some();
                    if let Some(next) = next.filter(|_| hand_over) {
                        tracing::info!(
                            "game generate: {} refused the request ({message}); trying {}",
                            host_of(url),
                            host_of(next)
                        );
                    }
                    failures.push((host_of(url), message));
                    if !hand_over {
                        break;
                    }
                }
            }
        }

        self.usage().release(today);
        let message = match failures.as_slice() {
            [(_, only)] => only.clone(),
            all => all
                .iter()
                .map(|(host, message)| format!("{host}: {message}"))
                .collect::<Vec<_>>()
                .join("; "),
        };
        tracing::warn!(
            "game generate: {what} failed after {} ms: {message}",
            started.elapsed().as_millis()
        );
        Err(GenerateError::Upstream(message))
    }

    /// One `generateContent` call.
    async fn request_image(
        &self,
        url: &str,
        key: &str,
        prompt: &str,
        image: Option<&InputImage>,
    ) -> Result<GeneratedImage, CallFailure> {
        let body = generate_content_body(prompt, image);
        let mut resp = self
            .http
            .post(url)
            .query(&[("key", key)])
            .json(&body)
            .send()
            .await
            .map_err(describe_transport_error)?;
        let status = resp.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(describe_transport_error)? {
            if bytes.len() + chunk.len() > MAX_UPSTREAM_REPLY_BYTES {
                return Err(format!(
                    "the image provider's reply is larger than {} MB",
                    MAX_UPSTREAM_REPLY_BYTES / (1024 * 1024)
                )
                .into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            return Err(CallFailure {
                message: upstream_error_message(status.as_u16(), &bytes),
                endpoint_refused: endpoint_refused(status.as_u16(), &bytes),
            });
        }
        Ok(parse_generate_content_reply(&bytes)?)
    }
}

impl IntelligenceService {
    /// `POST /api/game/generate`: see [`MonsterGenerator::generate`].
    pub async fn generate_game_image(
        &self,
        req: &GenerateGameImageRequest,
    ) -> Result<GenerateGameImageResponse, GenerateError> {
        self.monster_gen.generate(req).await
    }
}

#[cfg(test)]
mod tests {
    use std::{
        collections::{HashMap, VecDeque},
        sync::Arc,
    };

    use axum::{Router, body::Bytes, extract::State, http::StatusCode, http::Uri};
    use base64::engine::general_purpose::STANDARD;
    use tokio::net::TcpListener;

    use super::*;

    const KEY: &str = "AQ.test-key-0123456789";

    fn png_bytes() -> Vec<u8> {
        let mut bytes = PNG_SIGNATURE.to_vec();
        bytes.extend(b"rest of a png");
        bytes
    }

    fn config(endpoint: Option<String>, limit: u32) -> MonsterGenConfig {
        MonsterGenConfig {
            api_key: Some(KEY.to_string()),
            model: "test-image-model".to_string(),
            endpoint,
            daily_limit: limit,
        }
    }

    fn reference(prompt: &str) -> GenerateGameImageRequest {
        GenerateGameImageRequest {
            step: GameGenerateStep::Reference,
            pose: None,
            prompt: Some(prompt.to_string()),
            reference_png_base64: None,
            base_png_base64: None,
        }
    }

    fn pose(pose: Option<GameGeneratePose>, base: Option<String>) -> GenerateGameImageRequest {
        GenerateGameImageRequest {
            step: GameGenerateStep::Pose,
            pose,
            prompt: None,
            reference_png_base64: None,
            base_png_base64: base,
        }
    }

    fn bad(result: Result<GenerationPlan, GenerateError>) -> String {
        match result {
            Err(GenerateError::BadRequest(message)) => message,
            other => panic!("expected a 400, got {other:?}"),
        }
    }

    fn image_reply(data: &[u8]) -> Value {
        json!({
            "candidates": [{
                "content": { "role": "model", "parts": [
                    { "text": "Here is your creature." },
                    { "inlineData": { "mimeType": "image/png", "data": STANDARD.encode(data) } }
                ]},
                "finishReason": "STOP"
            }]
        })
    }

    #[test]
    fn endpoint_follows_the_key_and_the_override() {
        assert_eq!(
            generate_content_url("AIzaSyExample", "gemini-2.5-flash-image", None),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent"
        );
        // An `AQ.` key also starts on the Gemini API (the user's key is blocked on Vertex express).
        assert_eq!(
            generate_content_url("AQ.Ab8Example", "gemini-2.5-flash-image", None),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent"
        );
        assert_eq!(
            generate_content_url(
                "AIzaX",
                "m1",
                Some("http://127.0.0.1:9/v1beta/models/{model}:generateContent")
            ),
            "http://127.0.0.1:9/v1beta/models/m1:generateContent"
        );
        assert_eq!(
            generate_content_url("AQ.x", "m1", Some("https://proxy.example/generate")),
            "https://proxy.example/generate"
        );

        let env: HashMap<&str, &str> = HashMap::from([
            ("NANOBANANA_API", "  AIzaSyExample  "),
            ("NANOBANANA_MODEL", ""),
            ("NANOBANANA_ENDPOINT", "   "),
            ("NANOBANANA_DAILY_LIMIT", "5"),
        ]);
        let cfg = MonsterGenConfig::from_lookup(|k| env.get(k).map(|v| v.to_string()));
        assert_eq!(cfg.api_key.as_deref(), Some("AIzaSyExample"));
        assert_eq!(cfg.model, DEFAULT_NANOBANANA_MODEL);
        assert_eq!(cfg.endpoint, None);
        assert_eq!(cfg.daily_limit, 5);
        assert!(
            cfg.endpoint_url()
                .unwrap()
                .starts_with("https://generativelanguage")
        );
        assert!(!cfg.endpoint_url().unwrap().contains("AIzaSyExample"));
        assert!(!format!("{cfg:?}").contains("AIzaSyExample"));

        // Vertex AI (express mode) is the fallback for every key; an override is alone.
        let vertex_first = MonsterGenConfig {
            api_key: Some("AQ.Ab8Example".into()),
            ..MonsterGenConfig::default()
        };
        assert_eq!(
            vertex_first.endpoint_urls(),
            [
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
                "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash-image:generateContent",
            ]
        );
        assert_eq!(cfg.endpoint_urls().len(), 2);
        assert!(cfg.endpoint_urls()[1].starts_with("https://aiplatform.googleapis.com/"));
        let overridden = MonsterGenConfig {
            endpoint: Some("http://127.0.0.1:9/{model}".into()),
            ..vertex_first.clone()
        };
        assert_eq!(
            overridden.endpoint_urls(),
            ["http://127.0.0.1:9/gemini-2.5-flash-image"]
        );

        let empty = MonsterGenConfig::from_lookup(|k| {
            (k == "NANOBANANA_API" || k == "NANOBANANA_DAILY_LIMIT").then(|| "lots".to_string())
        });
        assert_eq!(empty.daily_limit, DEFAULT_NANOBANANA_DAILY_LIMIT);
        let unset = MonsterGenConfig::from_lookup(|_| Some(String::new()));
        assert!(!unset.is_configured());
        assert_eq!(unset.endpoint_url(), None);
        assert!(unset.endpoint_urls().is_empty());
        assert_eq!(unset, MonsterGenConfig::default());
    }

    #[test]
    fn request_body_has_the_text_and_the_inline_image() {
        let plan = plan_generation(&pose(
            Some(GameGeneratePose::Hurt),
            Some(STANDARD.encode(png_bytes())),
        ))
        .unwrap();
        let body = generate_content_body(&plan.prompt, plan.image.as_ref());
        assert_eq!(body["contents"].as_array().map(Vec::len), Some(1));
        assert_eq!(body["contents"][0]["role"], "user");
        let parts = body["contents"][0]["parts"].as_array().unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0]["text"], plan.prompt.as_str());
        assert_eq!(parts[1]["inlineData"]["mimeType"], "image/png");
        let data = parts[1]["inlineData"]["data"].as_str().unwrap();
        assert_eq!(STANDARD.decode(data).unwrap(), png_bytes());
        assert_eq!(
            body["generationConfig"],
            json!({ "responseModalities": ["IMAGE", "TEXT"] })
        );

        let text_only = generate_content_body("a slime", None);
        assert_eq!(
            text_only["contents"][0]["parts"],
            json!([{ "text": "a slime" }])
        );
    }

    #[test]
    fn prompts_wrap_the_operator_text() {
        let plan =
            plan_generation(&reference("  a small round forest spirit made of moss.  ")).unwrap();
        assert_eq!(plan.step, GameGenerateStep::Reference);
        assert_eq!(plan.pose, None);
        assert!(plan.image.is_none());
        let p = &plan.prompt;
        assert!(
            p.contains("The creature: a small round forest spirit made of moss."),
            "{p}"
        );
        for rule in [
            "one original creature",
            "full body",
            "facing LEFT",
            "centered",
            "solid magenta (#FF00FF)",
            "no magenta or pink anywhere on the creature",
            "No text",
            "no shadow on the ground",
            "32x32",
        ] {
            assert!(p.contains(rule), "missing {rule:?}: {p}");
        }

        let mut with_image = reference("a moss spirit");
        with_image.reference_png_base64 = Some(STANDARD.encode(png_bytes()));
        let plan = plan_generation(&with_image).unwrap();
        assert!(plan.prompt.contains("attached image"));
        assert_eq!(plan.image.unwrap().mime, "image/png");
        let mut image_only = with_image.clone();
        image_only.prompt = Some("   ".into());
        assert!(
            plan_generation(&image_only)
                .unwrap()
                .prompt
                .contains("attached image")
        );

        let base = STANDARD.encode(png_bytes());
        for (which, words) in [
            (GameGeneratePose::IdleAlt, "breathing in"),
            (GameGeneratePose::Hurt, "flinching back to the right"),
            (GameGeneratePose::DeathFall, "collapsing"),
            (GameGeneratePose::DeathDown, "lying defeated"),
        ] {
            let plan = plan_generation(&pose(Some(which), Some(base.clone()))).unwrap();
            assert_eq!(plan.pose, Some(which));
            assert!(plan.prompt.contains("SAME creature"), "{}", plan.prompt);
            assert!(plan.prompt.contains(words), "{}", plan.prompt);
            assert!(plan.prompt.contains("facing LEFT"));
            assert_eq!(
                plan.image.as_ref().map(|i| i.bytes.clone()),
                Some(png_bytes())
            );
        }
        let mut extra = pose(Some(GameGeneratePose::Hurt), Some(base));
        extra.prompt = Some("make the eyes red".into());
        assert!(
            plan_generation(&extra)
                .unwrap()
                .prompt
                .ends_with(" Also: make the eyes red.")
        );
    }

    #[test]
    fn invalid_requests_are_400s() {
        let msg = bad(plan_generation(&reference("   ")));
        assert!(msg.contains("needs a prompt"), "{msg}");
        let msg = bad(plan_generation(&reference(&"x".repeat(1001))));
        assert!(msg.contains("limit is 1000"), "{msg}");
        assert!(plan_generation(&reference(&"é".repeat(1000))).is_ok());

        let base = STANDARD.encode(png_bytes());
        let msg = bad(plan_generation(&pose(None, Some(base))));
        assert!(msg.contains("needs a pose"), "{msg}");
        let msg = bad(plan_generation(&pose(Some(GameGeneratePose::Hurt), None)));
        assert!(msg.contains("needs base_png_base64"), "{msg}");
        let msg = bad(plan_generation(&pose(
            Some(GameGeneratePose::Hurt),
            Some(" ".into()),
        )));
        assert!(msg.contains("needs base_png_base64"), "{msg}");

        // Not an image, not base64, too big.
        let gif = STANDARD.encode(b"GIF89a.......");
        let msg = bad(plan_generation(&pose(
            Some(GameGeneratePose::Hurt),
            Some(gif),
        )));
        assert!(
            msg.contains("base_png_base64 must be a PNG or JPEG"),
            "{msg}"
        );
        let msg = bad(plan_generation(&pose(
            Some(GameGeneratePose::Hurt),
            Some("@@@".into()),
        )));
        assert!(msg.contains("not valid base64"), "{msg}");
        let mut big = png_bytes();
        big.resize(GAME_GENERATE_IMAGE_MAX_BYTES + 1, 0);
        let msg = bad(plan_generation(&pose(
            Some(GameGeneratePose::Hurt),
            Some(STANDARD.encode(&big)),
        )));
        assert!(msg.contains("limit is 4 MB"), "{msg}");
        big.truncate(GAME_GENERATE_IMAGE_MAX_BYTES);
        assert!(
            plan_generation(&pose(
                Some(GameGeneratePose::Hurt),
                Some(STANDARD.encode(&big))
            ))
            .is_ok()
        );
        let huge = "A".repeat(7 * 1024 * 1024);
        let mut req = reference("x");
        req.reference_png_base64 = Some(huge);
        assert!(bad(plan_generation(&req)).contains("reference_png_base64: the image is"));

        // A JPEG and a data URL are fine.
        let jpeg = decode_input_image(
            "f",
            &format!(
                "data:image/jpeg;base64,{}",
                STANDARD.encode([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10])
            ),
        )
        .unwrap();
        assert_eq!(jpeg.mime, "image/jpeg");
        assert!(decode_input_image("f", "data:image/png,raw").is_err());

        // Unknown steps and poses fail to deserialize (the route answers 400 with serde's text).
        let err = serde_json::from_value::<GenerateGameImageRequest>(json!({ "step": "sketch" }))
            .unwrap_err()
            .to_string();
        assert!(err.contains("unknown variant `sketch`"), "{err}");
        let err = serde_json::from_value::<GenerateGameImageRequest>(
            json!({ "step": "pose", "pose": "jump" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("unknown variant `jump`"), "{err}");
    }

    #[test]
    fn replies_are_parsed_for_their_first_image() {
        let image =
            parse_generate_content_reply(image_reply(b"\x89PNGimage").to_string().as_bytes())
                .unwrap();
        assert_eq!(
            image,
            GeneratedImage {
                mime: "image/png".into(),
                bytes: b"\x89PNGimage".to_vec()
            }
        );

        // snake_case spelling, a thought image skipped, no mime type (sniffed).
        let reply = json!({ "candidates": [{ "content": { "parts": [
            { "thought": true, "inlineData": { "mimeType": "image/png", "data": STANDARD.encode(b"draft") } },
            { "inline_data": { "data": STANDARD.encode([0xFF, 0xD8, 0xFF, 1]) } }
        ]}}]});
        let image = parse_generate_content_reply(reply.to_string().as_bytes()).unwrap();
        assert_eq!(image.mime, "image/jpeg");
        assert_eq!(image.bytes, [0xFF, 0xD8, 0xFF, 1]);

        let refused = json!({ "candidates": [{
            "content": { "parts": [{ "text": "I can't draw that." }] },
            "finishReason": "IMAGE_SAFETY"
        }]});
        let msg = parse_generate_content_reply(refused.to_string().as_bytes()).unwrap_err();
        assert_eq!(
            msg,
            "the model returned no image (finish reason IMAGE_SAFETY): I can't draw that."
        );
        let blocked = json!({ "promptFeedback": { "blockReason": "PROHIBITED_CONTENT" } });
        let msg = parse_generate_content_reply(blocked.to_string().as_bytes()).unwrap_err();
        assert!(msg.contains("prompt blocked: PROHIBITED_CONTENT"), "{msg}");
        let msg = parse_generate_content_reply(b"{}").unwrap_err();
        assert!(msg.contains("no candidates"), "{msg}");
        let msg = parse_generate_content_reply(b"<html>oops</html>").unwrap_err();
        assert!(msg.contains("not JSON"), "{msg}");
    }

    #[test]
    fn provider_errors_are_summarized_without_the_key() {
        let body = json!({ "error": {
            "code": 400,
            "message": "API key not valid. Please pass a valid API key.",
            "status": "INVALID_ARGUMENT"
        }});
        assert_eq!(
            upstream_error_message(400, body.to_string().as_bytes()),
            "the image provider answered HTTP 400 INVALID_ARGUMENT: API key not valid. Please pass a valid API key."
        );
        let array = json!([{ "error": { "code": 429, "message": "Quota exceeded", "status": "RESOURCE_EXHAUSTED" } }]);
        assert!(
            upstream_error_message(429, array.to_string().as_bytes())
                .ends_with("RESOURCE_EXHAUSTED: Quota exceeded")
        );
        assert_eq!(
            upstream_error_message(404, b"<!DOCTYPE html><html>..."),
            "the image provider answered HTTP 404"
        );
        assert_eq!(
            upstream_error_message(500, b"  "),
            "the image provider answered HTTP 500"
        );

        assert!(endpoint_refused(
            403,
            br#"{"error":{"status":"PERMISSION_DENIED"}}"#
        ));
        assert!(endpoint_refused(401, b""));
        assert!(endpoint_refused(404, b"model not found"));
        assert!(endpoint_refused(400, body.to_string().as_bytes()));
        assert!(endpoint_refused(
            400,
            br#"{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}"#
        ));
        assert!(!endpoint_refused(
            400,
            br#"{"error":{"message":"Invalid JSON payload"}}"#
        ));
        assert!(!endpoint_refused(429, b"quota"));
        assert!(!endpoint_refused(500, b""));

        let leaked = format!(
            "bad key {KEY} at https://x/y:generateContent?key={KEY}&alt=json and key=other)"
        );
        let clean = scrub_secret(&leaked, KEY);
        assert!(
            !clean.contains(KEY) && !clean.contains("test-key"),
            "{clean}"
        );
        assert!(!clean.contains("other"), "{clean}");
        assert!(clean.contains("?key=[redacted]&alt=json"), "{clean}");
    }

    #[test]
    fn the_daily_count_resets_each_day_and_failures_give_their_slot_back() {
        let day1 = NaiveDate::from_ymd_opt(2026, 11, 30).unwrap();
        let day2 = day1.succ_opt().unwrap();
        let mut usage = DailyUsage::default();
        assert_eq!(usage.remaining(day1, 2), 2);
        assert_eq!(usage.reserve(day1, 2), Some(1));
        assert_eq!(usage.reserve(day1, 2), Some(0));
        assert_eq!(usage.reserve(day1, 2), None);
        usage.release(day1);
        assert_eq!(usage.remaining(day1, 2), 1);
        assert_eq!(usage.reserve(day1, 2), Some(0));
        assert_eq!(usage.remaining(day2, 2), 2);
        assert_eq!(usage.reserve(day2, 2), Some(1));
        usage.release(day1); // a slot of yesterday doesn't free one of today
        assert_eq!(usage.remaining(day2, 2), 1);
        assert_eq!(DailyUsage::default().reserve(day1, 0), None);
    }

    /// What the mock provider received.
    #[derive(Clone, Default)]
    struct Mock {
        calls: Arc<Mutex<Vec<(String, Value)>>>,
        replies: Arc<Mutex<VecDeque<(StatusCode, String)>>>,
    }

    async fn mock_provider(state: Mock) -> String {
        async fn handle(State(mock): State<Mock>, uri: Uri, body: Bytes) -> (StatusCode, String) {
            let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            mock.calls.lock().unwrap().push((uri.to_string(), body));
            mock.replies
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or((StatusCode::INTERNAL_SERVER_ERROR, "no reply queued".into()))
        }
        let app = Router::new().fallback(handle).with_state(state);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        format!("http://{addr}/v1beta/models/{{model}}:generateContent")
    }

    #[tokio::test]
    async fn generator_calls_the_endpoint_and_enforces_the_daily_limit() {
        let mock = Mock::default();
        let endpoint = mock_provider(mock.clone()).await;
        let generator = MonsterGenerator::new(config(Some(endpoint), 2));
        let queue = |status: StatusCode, body: Value| {
            mock.replies
                .lock()
                .unwrap()
                .push_back((status, body.to_string()));
        };

        // Not configured: 503 without calling anything.
        let unconfigured = MonsterGenerator::new(MonsterGenConfig::default());
        assert_eq!(
            unconfigured
                .generate(&reference("a slime"))
                .await
                .unwrap_err(),
            GenerateError::NotConfigured
        );
        assert_eq!(GenerateError::NotConfigured.status_code(), 503);

        // A reference image: model in the path, key as the `key` parameter, the prompt template.
        queue(StatusCode::OK, image_reply(b"\x89PNG-reference"));
        let reply = generator
            .generate(&reference("a moss spirit"))
            .await
            .unwrap();
        assert_eq!(
            STANDARD.decode(&reply.png_base64).unwrap(),
            b"\x89PNG-reference"
        );
        assert_eq!(reply.mime, "image/png");
        assert_eq!(reply.model, "test-image-model");
        assert_eq!(reply.step, GameGenerateStep::Reference);
        assert_eq!(reply.pose, None);
        assert_eq!(reply.remaining_today, 1);
        {
            let calls = mock.calls.lock().unwrap();
            let (uri, body) = &calls[0];
            assert_eq!(
                uri,
                &format!(
                    "/v1beta/models/test-image-model:generateContent?key={}",
                    KEY
                )
            );
            let text = body["contents"][0]["parts"][0]["text"].as_str().unwrap();
            assert!(text.contains("The creature: a moss spirit.") && text.contains("facing LEFT"));
            assert_eq!(
                body["generationConfig"]["responseModalities"],
                json!(["IMAGE", "TEXT"])
            );
        }

        // A provider error that echoes the key: 502 without it, and the slot comes back.
        queue(
            StatusCode::FORBIDDEN,
            json!({ "error": { "code": 403, "status": "PERMISSION_DENIED",
                    "message": format!("key {KEY} is not allowed: ...?key={KEY}") } }),
        );
        let err = generator
            .generate(&pose(
                Some(GameGeneratePose::Hurt),
                Some(STANDARD.encode(png_bytes())),
            ))
            .await
            .unwrap_err();
        assert_eq!(err.status_code(), 502);
        assert_eq!(err.code(), "upstream");
        assert!(
            err.message().contains("HTTP 403 PERMISSION_DENIED"),
            "{err}"
        );
        assert!(!err.message().contains("test-key"), "{err}");
        assert_eq!(generator.remaining_today(), 1);
        {
            let calls = mock.calls.lock().unwrap();
            let parts = calls[1].1["contents"][0]["parts"]
                .as_array()
                .unwrap()
                .clone();
            assert_eq!(parts[1]["inlineData"]["mimeType"], "image/png");
        }

        // A reply without an image is a 502 too.
        queue(
            StatusCode::OK,
            json!({ "candidates": [{ "content": { "parts": [{ "text": "no" }] }, "finishReason": "IMAGE_SAFETY" }] }),
        );
        let err = generator.generate(&reference("x")).await.unwrap_err();
        assert!(
            matches!(&err, GenerateError::Upstream(m) if m.contains("no image (finish reason IMAGE_SAFETY)")),
            "{err}"
        );

        // A pose, then the limit (2 a day) is reached: 429, the provider isn't called.
        queue(StatusCode::OK, image_reply(b"\x89PNG-hurt"));
        let reply = generator
            .generate(&pose(
                Some(GameGeneratePose::DeathDown),
                Some(STANDARD.encode(png_bytes())),
            ))
            .await
            .unwrap();
        assert_eq!(reply.pose, Some(GameGeneratePose::DeathDown));
        assert_eq!(reply.step, GameGenerateStep::Pose);
        assert_eq!(reply.remaining_today, 0);
        let calls_before = mock.calls.lock().unwrap().len();
        let err = generator
            .generate(&reference("one more"))
            .await
            .unwrap_err();
        assert!(
            matches!(err, GenerateError::DailyLimit { limit: 2, retry_after_secs } if (1..=86_400).contains(&retry_after_secs))
        );
        assert_eq!(err.status_code(), 429);
        assert_eq!(mock.calls.lock().unwrap().len(), calls_before);
        // Validation still comes first.
        assert_eq!(
            generator
                .generate(&reference(" "))
                .await
                .unwrap_err()
                .status_code(),
            400
        );

        // An unreachable provider: 502 without the key or the URL.
        let gone = MonsterGenerator::new(config(
            Some("http://127.0.0.1:1/v1beta/models/{model}:generateContent".into()),
            5,
        ));
        let err = gone.generate(&reference("x")).await.unwrap_err();
        assert!(
            matches!(&err, GenerateError::Upstream(m) if m.starts_with("could not reach the image provider")),
            "{err}"
        );
        assert!(
            !err.message().contains("test-key") && !err.message().contains("127.0.0.1:1/"),
            "{err}"
        );
        assert_eq!(gone.remaining_today(), 5);
    }

    #[tokio::test]
    async fn an_endpoint_refusing_the_key_hands_over_to_the_other_once() {
        let (vertex, gemini) = (Mock::default(), Mock::default());
        let vertex_url = mock_provider(vertex.clone()).await;
        let gemini_url = mock_provider(gemini.clone()).await;
        let blocked = json!({ "error": { "code": 403, "status": "PERMISSION_DENIED",
            "message": "Requests to this API aiplatform.googleapis.com method google.cloud.aiplatform.v1.PredictionService.GenerateContent are blocked." } });
        let queue = |mock: &Mock, status: StatusCode, body: Value| {
            mock.replies
                .lock()
                .unwrap()
                .push_back((status, body.to_string()));
        };
        let calls = |mock: &Mock| mock.calls.lock().unwrap().len();
        let generator = MonsterGenerator::with_endpoints(
            config(None, 10),
            vec![vertex_url.clone(), gemini_url.clone()],
        );
        assert_eq!(generator.current_endpoint(), Some(vertex_url.as_str()));

        // The first endpoint refuses the key: the second one answers, and is used first from then on.
        queue(&vertex, StatusCode::FORBIDDEN, blocked.clone());
        queue(&gemini, StatusCode::OK, image_reply(b"\x89PNG-from-gemini"));
        let reply = generator
            .generate(&reference("a moss spirit"))
            .await
            .unwrap();
        assert_eq!(
            STANDARD.decode(&reply.png_base64).unwrap(),
            b"\x89PNG-from-gemini"
        );
        assert_eq!(reply.remaining_today, 9, "one generation, two calls");
        assert_eq!((calls(&vertex), calls(&gemini)), (1, 1));
        assert_eq!(generator.current_endpoint(), Some(gemini_url.as_str()));
        queue(&gemini, StatusCode::OK, image_reply(b"\x89PNG-again"));
        generator.generate(&reference("again")).await.unwrap();
        assert_eq!((calls(&vertex), calls(&gemini)), (1, 2));

        // A request problem (not the key) or a quota error is not retried elsewhere.
        queue(
            &gemini,
            StatusCode::BAD_REQUEST,
            json!({ "error": { "code": 400, "status": "INVALID_ARGUMENT", "message": "Invalid value at 'contents'" } }),
        );
        let err = generator.generate(&reference("x")).await.unwrap_err();
        assert!(
            err.message()
                .starts_with("the image provider answered HTTP 400"),
            "{err}"
        );
        queue(
            &gemini,
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": { "code": 429, "status": "RESOURCE_EXHAUSTED", "message": "Quota exceeded" } }),
        );
        generator.generate(&reference("x")).await.unwrap_err();
        assert_eq!((calls(&vertex), calls(&gemini)), (1, 4));

        // Both refuse: one 502 naming both endpoints, the key in neither, the slot given back.
        queue(
            &gemini,
            StatusCode::NOT_FOUND,
            json!({ "error": { "code": 404, "status": "NOT_FOUND", "message": format!("models/x is not found for key={KEY}") } }),
        );
        queue(&vertex, StatusCode::FORBIDDEN, blocked);
        let before = generator.remaining_today();
        let err = generator.generate(&reference("x")).await.unwrap_err();
        assert_eq!(err.status_code(), 502);
        let message = err.message();
        let (gemini_host, vertex_host) = (host_of(&gemini_url), host_of(&vertex_url));
        assert!(
            message.starts_with(&format!(
                "{gemini_host}: the image provider answered HTTP 404 NOT_FOUND"
            )),
            "{message}"
        );
        assert!(
            message.contains(&format!(
                "; {vertex_host}: the image provider answered HTTP 403 PERMISSION_DENIED"
            )),
            "{message}"
        );
        assert!(!message.contains("test-key"), "{message}");
        assert_eq!(generator.remaining_today(), before);
        assert_eq!((calls(&vertex), calls(&gemini)), (2, 5));
        assert_eq!(generator.current_endpoint(), Some(gemini_url.as_str()));
    }
}
