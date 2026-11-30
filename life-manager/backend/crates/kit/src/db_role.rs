//! Per-service database roles (`DB_ROLE`).
//!
//! Every process connects with the same `DATABASE_URL` user (`hermes`); a service process then runs
//! `SET ROLE svc_<name>` on each pooled connection, so Postgres itself refuses writes to tables the
//! service doesn't own (see [`crate::ownership`]). No passwords or `pg_hba` changes: the roles are
//! `NOLOGIN`, and the connecting user is a member of each (migration `0005_service_roles.sql`).
//!
//! `DB_ROLE`:
//! - unset: a service runs as its own role (`svc_<name>`), the monolith as the connecting user;
//! - `none` / `off`: the connecting user's full rights (opt out, e.g. a database where the
//!   migrator couldn't create roles);
//! - any other value: that role.

use sqlx::{Connection, PgConnection, Row};

/// `DB_ROLE` as configured.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DbRoleSetting {
    /// Unset: the mode's default.
    Default,
    /// `none` / `off`: no `SET ROLE`.
    Disabled,
    /// An explicit role.
    Named(String),
}

impl DbRoleSetting {
    pub fn from_env() -> Result<Self, String> {
        match std::env::var("DB_ROLE") {
            Err(_) => Ok(Self::Default),
            Ok(raw) => Self::parse(&raw),
        }
    }

    pub fn parse(raw: &str) -> Result<Self, String> {
        let v = raw.trim();
        if v.is_empty() {
            return Ok(Self::Default);
        }
        match v.to_ascii_lowercase().as_str() {
            "none" | "off" | "false" | "0" => Ok(Self::Disabled),
            _ if valid_role_name(v) => Ok(Self::Named(v.to_string())),
            _ => Err(format!(
                "DB_ROLE must be `none` or a role name ([a-z_][a-z0-9_]*), got `{v}`"
            )),
        }
    }

    /// The role to `SET`, given the mode's default.
    pub fn resolve(&self, default: Option<String>) -> Option<String> {
        match self {
            Self::Default => default,
            Self::Disabled => None,
            Self::Named(name) => Some(name.clone()),
        }
    }
}

/// Lower-case identifier safe to interpolate (quoted) into `SET ROLE`.
pub fn valid_role_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase() || c == '_')
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        && name.len() <= 63
}

/// The statement run after connecting.
pub fn set_role_sql(role: &str) -> String {
    debug_assert!(valid_role_name(role));
    format!("SET ROLE \"{role}\"")
}

/// Fails with an actionable message when `role` doesn't exist or the connecting user can't
/// `SET ROLE` to it (checked on a plain connection before the pool is built).
pub async fn ensure_role_usable(database_url: &str, role: &str) -> anyhow::Result<()> {
    if !valid_role_name(role) {
        anyhow::bail!("invalid database role name `{role}`");
    }
    let mut conn = PgConnection::connect(database_url).await?;
    let row = sqlx::query(
        "SELECT \
            EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS role_exists, \
            current_user::text AS me",
    )
    .bind(role)
    .fetch_one(&mut conn)
    .await?;
    let exists: bool = row.try_get("role_exists")?;
    let me: String = row.try_get("me")?;
    if !exists {
        let _ = conn.close().await;
        anyhow::bail!(
            "database role `{role}` does not exist: migration 0005_service_roles.sql creates the \
             service roles (it needs a user with CREATEROLE, e.g. the image's superuser). Set \
             DB_ROLE=none to run this service with `{me}`'s full rights instead."
        );
    }
    let usable: bool = sqlx::query_scalar("SELECT pg_has_role(current_user, $1, 'MEMBER')")
        .bind(role)
        .fetch_one(&mut conn)
        .await?;
    let _ = conn.close().await;
    if !usable {
        anyhow::bail!(
            "database user `{me}` is not a member of `{role}` (GRANT {role} TO {me}), or set DB_ROLE=none"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_db_role() {
        assert_eq!(DbRoleSetting::parse("").unwrap(), DbRoleSetting::Default);
        assert_eq!(
            DbRoleSetting::parse(" None ").unwrap(),
            DbRoleSetting::Disabled
        );
        assert_eq!(
            DbRoleSetting::parse("svc_todos").unwrap(),
            DbRoleSetting::Named("svc_todos".into())
        );
        assert!(DbRoleSetting::parse("svc_todos\"; DROP").is_err());
        assert!(DbRoleSetting::parse("Svc").is_err());
        assert_eq!(
            DbRoleSetting::Default.resolve(Some("svc_goals".into())),
            Some("svc_goals".into())
        );
        assert_eq!(
            DbRoleSetting::Disabled.resolve(Some("svc_goals".into())),
            None
        );
        assert_eq!(set_role_sql("svc_x"), "SET ROLE \"svc_x\"");
    }
}
