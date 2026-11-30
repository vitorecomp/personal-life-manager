//! Environment helpers and the Postgres connection pool.

use std::{str::FromStr, time::Duration};

use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};

/// Splits a comma-separated env value into trimmed, non-empty entries.
pub fn parse_env_list(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// A trimmed env value; unset and empty values both count as `None`.
pub fn env_trimmed(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// `DB_MAX_CONNECTIONS` (at least 1) when set. Each process keeps its own pool, so the sum over all
/// running processes must stay below Postgres' `max_connections` (100 by default); without it the
/// caller's default applies (16 for the monolith, a few per service in the split stack).
pub fn db_max_connections_from_env() -> Option<u32> {
    env_trimmed("DB_MAX_CONNECTIONS")
        .and_then(|v| v.parse::<u32>().ok())
        .map(|n| n.max(1))
}

/// Connects a pool of at most `max_connections` connections.
pub async fn connect_pool(database_url: &str, max_connections: u32) -> Result<PgPool, sqlx::Error> {
    connect_pool_as(database_url, max_connections, None).await
}

/// Connects a pool whose connections `SET ROLE role` right after connecting (see
/// [`crate::db_role`]); `None` keeps the connecting user's rights.
pub async fn connect_pool_as(
    database_url: &str,
    max_connections: u32,
    role: Option<&str>,
) -> Result<PgPool, sqlx::Error> {
    let opts = PgConnectOptions::from_str(database_url)?;
    let mut pool_opts = PgPoolOptions::new()
        .max_connections(max_connections.max(1))
        .acquire_timeout(Duration::from_secs(15));
    if let Some(role) = role {
        if !crate::db_role::valid_role_name(role) {
            return Err(sqlx::Error::Configuration(
                format!("invalid database role name `{role}`").into(),
            ));
        }
        let statement = crate::db_role::set_role_sql(role);
        pool_opts = pool_opts.after_connect(move |conn, _meta| {
            let statement = statement.clone();
            Box::pin(async move {
                sqlx::Executor::execute(&mut *conn, statement.as_str()).await?;
                Ok(())
            })
        });
    }
    pool_opts.connect_with(opts).await
}

/// Database name of a Postgres URL (`postgres://u:p@host:5432/hermes_os` -> `hermes_os`), used to
/// keep the event channels of separate databases (parallel test runs, a smoke stack) apart.
pub fn database_name(database_url: &str) -> String {
    PgConnectOptions::from_str(database_url)
        .ok()
        .and_then(|o| o.get_database().map(str::to_string))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "hermes_os".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_list_and_database_name() {
        assert_eq!(parse_env_list(" a, ,b ,"), vec!["a", "b"]);
        assert_eq!(
            database_name("postgres://hermes:hermes@127.0.0.1:5432/hermes_test_1"),
            "hermes_test_1"
        );
        assert_eq!(database_name("not a url"), "hermes_os");
    }
}
