//! Serde helper for PATCH-style request fields where an absent key and an explicit `null` mean
//! different things: absent = leave the column unchanged, `null` = clear it.
//!
//! Use on an `Option<Option<T>>` field together with `#[serde(default)]`:
//! absent -> `None`, `null` -> `Some(None)`, value -> `Some(Some(value))`.

use serde::{Deserialize, Deserializer};

pub fn deserialize<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Applies a PATCH field to the current value: `None` keeps it, `Some(v)` replaces it (with
/// `Some(None)` clearing it).
pub fn apply<T>(patch: Option<Option<T>>, current: Option<T>) -> Option<T> {
    match patch {
        Some(value) => value,
        None => current,
    }
}
