//! The workspace SQLx migrations (`backend/migrations/*.sql`), embedded at compile time.
//!
//! Who migrates: the monolith, `server migrate`, and in the split stack the platform service (or
//! every service when the database roles are off, `DB_ROLE=none`). With roles on, a service's own
//! connections can't run DDL, so migrations always go through a separate connection with the
//! connecting user's full rights ([`run_migrations_unrestricted`]), and the other services wait
//! until the schema reaches the version they were built with ([`wait_for_schema`]).

use std::time::{Duration, Instant};

use sqlx::{Connection, PgConnection, PgPool, migrate::Migrator};

/// Every migration of this build.
pub static MIGRATOR: Migrator = sqlx::migrate!("../../migrations");

/// Runs every pending migration. Safe to call from several processes at once: sqlx takes a Postgres
/// advisory lock before creating `_sqlx_migrations` and applying anything, so concurrent starts
/// queue up and the later ones find nothing left to do.
pub async fn run_migrations(pool: &PgPool) -> Result<(), sqlx::migrate::MigrateError> {
    MIGRATOR.run(pool).await
}

/// Runs the migrations on one dedicated connection without any `SET ROLE` (the pool of a service
/// may be restricted to its role, which can't create tables).
pub async fn run_migrations_unrestricted(database_url: &str) -> anyhow::Result<()> {
    let mut conn = PgConnection::connect(database_url).await?;
    let res = MIGRATOR.run(&mut conn).await;
    let _ = conn.close().await;
    res?;
    Ok(())
}

/// The newest migration version embedded in this binary.
pub fn latest_version() -> i64 {
    MIGRATOR.iter().map(|m| m.version).max().unwrap_or_default()
}

/// Newest successfully applied migration (0 before the first migration).
pub async fn applied_version(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    let exists: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL")
            .fetch_one(&mut *conn)
            .await?;
    if !exists {
        return Ok(0);
    }
    sqlx::query_scalar("SELECT COALESCE(MAX(version), 0) FROM _sqlx_migrations WHERE success")
        .fetch_one(&mut *conn)
        .await
}

/// Polls until the database has every migration this binary knows about (the migrating process
/// applies them), or `timeout` passes.
pub async fn wait_for_schema(database_url: &str, timeout: Duration) -> anyhow::Result<i64> {
    let wanted = latest_version();
    let deadline = Instant::now() + timeout;
    loop {
        let last = match PgConnection::connect(database_url).await {
            Ok(mut conn) => {
                let applied = applied_version(&mut conn).await;
                let _ = conn.close().await;
                match applied {
                    Ok(v) if v >= wanted => return Ok(v),
                    Ok(v) => format!("schema at {v}, waiting for {wanted}"),
                    Err(e) => e.to_string(),
                }
            }
            Err(e) => e.to_string(),
        };
        if Instant::now() >= deadline {
            anyhow::bail!(
                "the database schema never reached migration {wanted} ({last}); the platform \
                 service (or `server migrate`) applies migrations when database roles are on"
            );
        }
        tracing::info!("waiting for migrations: {last}");
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}
