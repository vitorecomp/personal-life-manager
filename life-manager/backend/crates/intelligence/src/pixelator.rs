//! Server-side pixelation of gallery characters: `node pixelate.mjs` (the codixel core, MIT, the
//! same file the web monster wizard vendors) with one JSON request on stdin and one JSON reply on
//! stdout. See `pixelator/pixelate.mjs` for the pipeline and the frame derivation.
//!
//! The script and the core are compiled into the binary and written, once per process, to a
//! private folder (`$TMPDIR/hermes-pixelator-<pid>-<random>/`, mode 0700), so a deployment needs
//! nothing but a `node` binary on `PATH` (the runtime image copies it from the web build stage).
//! `HERMES_PIXELATOR_SCRIPT` runs another copy of `pixelate.mjs` instead (it loads `pixel.js`
//! from its own folder).

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use base64::Engine;
use hermes_domain::{
    GALLERY_PORTRAIT_SIZE, GALLERY_SHEET_HEIGHT, GALLERY_SHEET_WIDTH, GalleryKind,
    GalleryPixelParams, GalleryPose,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{io::AsyncWriteExt, sync::OnceCell};

use crate::game::png_dimensions;

/// The pixelator script and the codixel core it loads.
pub const PIXELATE_SCRIPT: &str = include_str!("../pixelator/pixelate.mjs");
pub const PIXEL_CORE: &str = include_str!("../pixelator/pixel.js");

/// Longest one pixelation may take before node is killed.
pub const PIXELATOR_TIMEOUT: Duration = Duration::from_secs(120);
/// Largest reply read from the script (a sheet and a portrait are a few hundred KB of base64).
const MAX_REPLY_BYTES: usize = 16 * 1024 * 1024;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// Where the pixelator runs (`HERMES_PIXELATOR_SCRIPT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PixelatorConfig {
    /// The node binary (`node`, found on `PATH`).
    pub node: String,
    /// `HERMES_PIXELATOR_SCRIPT`: a `pixelate.mjs` on disk; `None` runs the embedded copy.
    pub script: Option<PathBuf>,
    pub timeout: Duration,
}

impl Default for PixelatorConfig {
    fn default() -> Self {
        Self {
            node: "node".to_string(),
            script: None,
            timeout: PIXELATOR_TIMEOUT,
        }
    }
}

impl PixelatorConfig {
    pub fn from_env() -> Self {
        Self {
            // A relative path is relative to the folder of the root .env (like the other paths).
            script: hermes_life_ops::config::path_from_env("HERMES_PIXELATOR_SCRIPT"),
            ..Self::default()
        }
    }
}

/// Why a pixelation failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PixelatorError {
    /// node is missing or the script can't be written / started: nothing a retry fixes.
    Unavailable(String),
    /// The script refused the input (`failed` names the image: `reference`, `portrait`, a pose).
    Rejected {
        message: String,
        failed: Option<String>,
    },
    /// The script crashed, timed out or answered something unreadable.
    Crashed(String),
}

impl PixelatorError {
    pub fn message(&self) -> String {
        match self {
            Self::Unavailable(m) => format!("the pixelator is unavailable: {m}"),
            Self::Rejected { message, .. } => format!("pixelation failed: {message}"),
            Self::Crashed(m) => format!("the pixelator crashed: {m}"),
        }
    }
}

impl std::fmt::Display for PixelatorError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for PixelatorError {}

/// The box the standing base is fitted into (outline included): knights a little taller than
/// visitors, like the code-drawn placeholders (about 38 and 32 px).
pub fn base_fit(kind: GalleryKind) -> (i32, i32) {
    match kind {
        GalleryKind::Knight => (40, 40),
        GalleryKind::Visitor => (36, 34),
    }
}

/// The images of one character, raw (PNG bytes as the image model returned them).
#[derive(Debug, Clone, Default)]
pub struct CharacterImages<'a> {
    pub reference: &'a [u8],
    pub portrait: Option<&'a [u8]>,
    pub poses: Vec<(GalleryPose, &'a [u8])>,
}

/// A pixelated character: the 288×384 sheet and the 96×96 portrait (PNG bytes).
#[derive(Debug, Clone, PartialEq)]
pub struct PixelatedCharacter {
    pub sheet: Vec<u8>,
    pub portrait: Vec<u8>,
    /// `portrait` (the AI bust) or `reference` (head and shoulders of the reference).
    pub portrait_from: String,
    pub palette: Vec<[u8; 3]>,
    pub params: GalleryPixelParams,
    pub poses_used: Vec<String>,
    /// Poses whose image could not be pixelated (the base stands in on the sheet).
    pub pose_errors: BTreeMap<String, String>,
    pub portrait_error: Option<String>,
}

#[derive(Deserialize)]
struct CharacterReply {
    sheet: String,
    portrait: String,
    #[serde(default)]
    portrait_from: String,
    #[serde(default)]
    palette: Vec<[u8; 3]>,
    #[serde(default)]
    poses_used: Vec<String>,
    #[serde(default)]
    pose_errors: BTreeMap<String, String>,
    #[serde(default)]
    portrait_error: Option<String>,
}

/// Runs the pixelator script (see the module docs).
#[derive(Debug)]
pub struct Pixelator {
    config: PixelatorConfig,
    /// The embedded script, written on first use.
    extracted: OnceCell<PathBuf>,
}

impl Pixelator {
    pub fn new(config: PixelatorConfig) -> Self {
        Self {
            config,
            extracted: OnceCell::new(),
        }
    }

    pub fn from_env() -> Self {
        Self::new(PixelatorConfig::from_env())
    }

    pub fn config(&self) -> &PixelatorConfig {
        &self.config
    }

    /// The script to run: `HERMES_PIXELATOR_SCRIPT`, else the embedded copy (written once).
    async fn script_path(&self) -> Result<PathBuf, PixelatorError> {
        if let Some(script) = &self.config.script {
            return Ok(script.clone());
        }
        self.extracted
            .get_or_try_init(|| async {
                tokio::task::spawn_blocking(extract_embedded)
                    .await
                    .map_err(|e| PixelatorError::Unavailable(e.to_string()))?
            })
            .await
            .cloned()
    }

    /// One request → one reply (`ok: true`), or why not.
    pub async fn run(&self, request: &Value) -> Result<Value, PixelatorError> {
        let script = self.script_path().await?;
        let input = serde_json::to_vec(request)
            .map_err(|e| PixelatorError::Crashed(format!("could not encode the request: {e}")))?;
        let mut child = tokio::process::Command::new(&self.config.node)
            .arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| {
                PixelatorError::Unavailable(format!(
                    "could not start `{} {}`: {e} (is node installed and on PATH?)",
                    self.config.node,
                    script.display()
                ))
            })?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| PixelatorError::Crashed("no stdin".to_string()))?;
        // Write while the reply is read, so a big request can't deadlock on full pipes.
        let writer = tokio::spawn(async move {
            let _ = stdin.write_all(&input).await;
            let _ = stdin.shutdown().await;
        });
        let output = tokio::time::timeout(self.config.timeout, child.wait_with_output())
            .await
            .map_err(|_| {
                PixelatorError::Crashed(format!(
                    "no answer within {} s",
                    self.config.timeout.as_secs()
                ))
            })?
            .map_err(|e| PixelatorError::Crashed(e.to_string()))?;
        let _ = writer.await;
        if output.stdout.len() > MAX_REPLY_BYTES {
            return Err(PixelatorError::Crashed(
                "the reply is too large".to_string(),
            ));
        }
        let reply: Value = serde_json::from_slice(&output.stdout).map_err(|_| {
            let stderr = String::from_utf8_lossy(&output.stderr);
            PixelatorError::Crashed(format!(
                "exit {}, no JSON reply: {}",
                output.status,
                stderr.trim().chars().take(400).collect::<String>()
            ))
        })?;
        if reply["ok"].as_bool() == Some(true) {
            return Ok(reply);
        }
        let message = reply["error"]
            .as_str()
            .unwrap_or("unknown error")
            .chars()
            .take(600)
            .collect::<String>();
        if !output.status.success() {
            return Err(PixelatorError::Crashed(message));
        }
        Err(PixelatorError::Rejected {
            message,
            failed: reply["failed"].as_str().map(str::to_string),
        })
    }

    /// The node version, when the pixelator works at all.
    pub async fn ping(&self) -> Result<String, PixelatorError> {
        let reply = self.run(&json!({ "op": "ping" })).await?;
        Ok(reply["node"].as_str().unwrap_or("?").to_string())
    }

    /// A fully transparent PNG.
    pub async fn blank(&self, width: i32, height: i32) -> Result<Vec<u8>, PixelatorError> {
        let reply = self
            .run(&json!({ "op": "blank", "width": width, "height": height }))
            .await?;
        decode_png(&reply["png"], "blank", (width, height))
    }

    /// The sheet and portrait of a character from its raw images.
    pub async fn character(
        &self,
        kind: GalleryKind,
        params: GalleryPixelParams,
        images: &CharacterImages<'_>,
    ) -> Result<PixelatedCharacter, PixelatorError> {
        let params = params.clamped();
        let (fit_w, fit_h) = base_fit(kind);
        let poses: serde_json::Map<String, Value> = images
            .poses
            .iter()
            .map(|(pose, png)| (pose.as_str().to_string(), Value::String(B64.encode(png))))
            .collect();
        let request = json!({
            "op": "character",
            "params": params,
            "layout": { "fit": { "w": fit_w, "h": fit_h } },
            "reference": B64.encode(images.reference),
            "portrait": images.portrait.map(|p| B64.encode(p)),
            "poses": poses,
        });
        let reply = self.run(&request).await?;
        let sheet = decode_png(
            &reply["sheet"],
            "sheet",
            (GALLERY_SHEET_WIDTH, GALLERY_SHEET_HEIGHT),
        )?;
        let portrait = decode_png(
            &reply["portrait"],
            "portrait",
            (GALLERY_PORTRAIT_SIZE, GALLERY_PORTRAIT_SIZE),
        )?;
        let parsed: CharacterReply = serde_json::from_value(reply)
            .map_err(|e| PixelatorError::Crashed(format!("unreadable reply: {e}")))?;
        let _ = (parsed.sheet, parsed.portrait);
        Ok(PixelatedCharacter {
            sheet,
            portrait,
            portrait_from: parsed.portrait_from,
            palette: parsed.palette,
            params,
            poses_used: parsed.poses_used,
            pose_errors: parsed.pose_errors,
            portrait_error: parsed.portrait_error,
        })
    }
}

impl Drop for Pixelator {
    /// Removes the folder the embedded script was written to.
    fn drop(&mut self) {
        if let Some(dir) = self.extracted.get().and_then(|script| script.parent()) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

/// A base64 PNG of the reply, checked to be `expected` pixels.
fn decode_png(value: &Value, what: &str, expected: (i32, i32)) -> Result<Vec<u8>, PixelatorError> {
    let raw = value
        .as_str()
        .ok_or_else(|| PixelatorError::Crashed(format!("the reply has no {what}")))?;
    let png = B64
        .decode(raw)
        .map_err(|e| PixelatorError::Crashed(format!("the {what} is not base64: {e}")))?;
    let (w, h) = png_dimensions(&png)
        .map_err(|e| PixelatorError::Crashed(format!("the {what}: {}", e.message())))?;
    if (w as i32, h as i32) != expected {
        return Err(PixelatorError::Crashed(format!(
            "the {what} is {w}×{h}, expected {}×{}",
            expected.0, expected.1
        )));
    }
    Ok(png)
}

/// Writes the embedded script and core to a new private folder; returns the script's path.
fn extract_embedded() -> Result<PathBuf, PixelatorError> {
    let unavailable = |what: &str, e: std::io::Error| {
        PixelatorError::Unavailable(format!("could not {what}: {e}"))
    };
    let base = std::env::temp_dir();
    let mut last_err = None;
    for _ in 0..8 {
        let dir = base.join(format!(
            "hermes-pixelator-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        match create_private_dir(&dir) {
            Ok(()) => {
                std::fs::write(dir.join("pixel.js"), PIXEL_CORE)
                    .map_err(|e| unavailable("write pixel.js", e))?;
                let script = dir.join("pixelate.mjs");
                std::fs::write(&script, PIXELATE_SCRIPT)
                    .map_err(|e| unavailable("write pixelate.mjs", e))?;
                return Ok(script);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last_err = Some(e),
            Err(e) => return Err(unavailable("create the pixelator folder", e)),
        }
    }
    Err(unavailable(
        "create the pixelator folder",
        last_err.unwrap_or_else(|| std::io::Error::other("name collisions")),
    ))
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().mode(0o700).create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An RGBA PNG (stored deflate, filter 0) from a pixel function.
    pub(crate) fn rgba_png(w: u32, h: u32, px: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
        crate::gallery::test_png(w, h, px)
    }

    fn node_available() -> bool {
        std::process::Command::new("node")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success())
    }

    fn figure(w: u32, h: u32) -> Vec<u8> {
        rgba_png(w, h, |x, y| {
            let inside = x > w / 3 && x < 2 * w / 3 && y > h / 6 && y < h - h / 12;
            if !inside {
                [255, 0, 255, 255]
            } else if y < h / 3 {
                [230, 190, 150, 255]
            } else {
                [60, 90, 160, 255]
            }
        })
    }

    #[test]
    fn the_embedded_files_are_the_vendored_ones() {
        assert!(PIXEL_CORE.contains("MIT License"));
        assert!(PIXEL_CORE.contains("module.exports = P"));
        assert!(PIXELATE_SCRIPT.contains("op: \"ping\"") || PIXELATE_SCRIPT.contains("'ping'"));
        assert_eq!(base_fit(GalleryKind::Knight), (40, 40));
    }

    #[tokio::test]
    async fn node_pixelates_a_character_into_the_guild_sizes() {
        if !node_available() {
            eprintln!("SKIPPED: node is not on PATH (the pixelator needs it)");
            return;
        }
        let px = Pixelator::new(PixelatorConfig::default());
        assert!(px.ping().await.unwrap().starts_with('v'));

        let blank = px.blank(288, 384).await.unwrap();
        assert_eq!(png_dimensions(&blank).unwrap(), (288, 384));

        let reference = figure(128, 160);
        let pose = figure(160, 160);
        let out = px
            .character(
                GalleryKind::Knight,
                GalleryPixelParams::default(),
                &CharacterImages {
                    reference: &reference,
                    portrait: None,
                    poses: vec![(GalleryPose::Kneel, &pose), (GalleryPose::Work, b"nope")],
                },
            )
            .await
            .unwrap();
        assert_eq!(png_dimensions(&out.sheet).unwrap(), (288, 384));
        assert_eq!(png_dimensions(&out.portrait).unwrap(), (96, 96));
        assert_eq!(out.portrait_from, "reference");
        assert_eq!(out.poses_used, ["kneel"]);
        assert!(out.pose_errors["work"].contains("not a PNG"), "{out:?}");
        assert!(!out.palette.is_empty() && out.palette.len() <= 16);

        // A blank (all magenta) reference is refused, naming the step.
        let empty = rgba_png(64, 64, |_, _| [255, 0, 255, 255]);
        let err = px
            .character(
                GalleryKind::Visitor,
                GalleryPixelParams::default(),
                &CharacterImages {
                    reference: &empty,
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        assert!(
            matches!(&err, PixelatorError::Rejected { failed: Some(f), .. } if f == "reference"),
            "{err:?}"
        );

        // A missing node binary is "unavailable", not a crash.
        let missing = Pixelator::new(PixelatorConfig {
            node: "/nonexistent/node".into(),
            ..PixelatorConfig::default()
        });
        assert!(matches!(
            missing.ping().await.unwrap_err(),
            PixelatorError::Unavailable(_)
        ));
    }
}
