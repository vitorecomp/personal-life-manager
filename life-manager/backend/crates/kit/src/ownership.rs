//! Table ownership: which service may write which table of the shared database.
//!
//! Every service reads every table; only the owner of a table inserts, updates or deletes its rows.
//! Other services change it through the owner (its REST routes, `/internal/*` endpoints or an
//! `InternalEvent`). The split stack enforces this with one `NOLOGIN` Postgres role per service
//! (`svc_<name>`, created and granted by migration `0005_service_roles.sql`); the monolith keeps
//! the full role. The tests check that the database grants, the code's write statements and this
//! map agree, so a new table must be added here (and granted in its migration).
//!
//! Documented exceptions:
//! - **sync** writes the 8 tables the mobile app replicates ([`SYNC_REPLICATED_TABLES`]) in one
//!   transaction (ordered by the `sync_change_log` advisory lock), on top of its own log.
//! - every service touches [`AUTH_TOUCH_COLUMNS`] (`last_used_at` / `updated_at` of `api_tokens`
//!   and `web_sessions`): the auth middleware records when a credential was last used.
//! - the sync triggers (`fn_record_mobile_sync_change`, `fn_sync_change_log_assign_seq`) are
//!   `SECURITY DEFINER`, so writers of the replicated tables append to `sync_change_log` without
//!   holding rights on it.
//! - foreign keys `ON DELETE SET NULL` / `CASCADE` run as the table owner (Postgres' own rule).

use crate::service::Service;

/// Owner of every table in the `public` schema.
pub const TABLE_OWNERS: &[(&str, Service)] = &[
    // platform: the operator account and credentials
    ("users", Service::Platform),
    ("web_sessions", Service::Platform),
    ("api_tokens", Service::Platform),
    ("internal_service_secret", Service::Platform),
    // sync: the mobile change log
    ("sync_change_log", Service::Sync),
    // todos
    ("projects", Service::Todos),
    ("tasks", Service::Todos),
    ("time_sessions", Service::Todos),
    // routines
    ("routines", Service::Routines),
    ("routine_items", Service::Routines),
    ("routine_logs", Service::Routines),
    ("daily_checkins", Service::Routines),
    ("ideal_week_blocks", Service::Routines),
    // goals
    ("yearly_cycles", Service::Goals),
    ("goals", Service::Goals),
    ("goal_key_results", Service::Goals),
    ("goal_checkins", Service::Goals),
    // courses
    ("courses", Service::Courses),
    ("course_modules", Service::Courses),
    ("course_lessons", Service::Courses),
    // finance
    ("portfolio_assets", Service::Finance),
    ("monthly_investment_plans", Service::Finance),
    ("retirement_config", Service::Finance),
    ("portfolio_snapshots", Service::Finance),
    ("asset_quote_history", Service::Finance),
    ("fx_rates_cache", Service::Finance),
    // finance: market data (candles, fetch bookkeeping, dividends/splits, CDI/IPCA, Tesouro
    // Direto prices) and the transactions ledger with its import batches
    ("market_candles", Service::Finance),
    ("market_series", Service::Finance),
    ("market_events", Service::Finance),
    ("benchmark_rates", Service::Finance),
    ("tesouro_prices", Service::Finance),
    ("portfolio_import_batches", Service::Finance),
    ("portfolio_transactions", Service::Finance),
    // dashboards
    ("dashboards", Service::Dashboards),
    ("dashboard_widgets", Service::Dashboards),
    // servers
    ("server_nodes", Service::Servers),
    // intelligence: Hermes sessions, MCP gate, knights (quests, runs), vault index, companion
    // phrases, game assets, gateway session metadata, the guild (shared MCP policy, councils)
    ("vault_embeddings", Service::Intelligence),
    ("agents", Service::Intelligence),
    ("agent_triggers", Service::Intelligence),
    ("hermes_sessions_index", Service::Intelligence),
    ("agent_runs", Service::Intelligence),
    ("pending_mcp_approvals", Service::Intelligence),
    ("mcp_undo_actions", Service::Intelligence),
    ("companion_offline_phrases", Service::Intelligence),
    ("game_assets", Service::Intelligence),
    ("agent_quests", Service::Intelligence),
    ("session_meta", Service::Intelligence),
    ("guild_policy", Service::Intelligence),
    ("guild_councils", Service::Intelligence),
    ("guild_council_turns", Service::Intelligence),
    // the character gallery: raw AI images of looks, credits, generation jobs
    ("game_asset_sources", Service::Intelligence),
    ("gallery_credits", Service::Intelligence),
    ("gallery_credit_log", Service::Intelligence),
    ("gallery_jobs", Service::Intelligence),
];

/// Tables no service writes at runtime (only the migrator, connected without a service role).
pub const UNOWNED_TABLES: &[&str] = &["_sqlx_migrations"];

/// The tables mobile sync writes in one transaction (sync's exception; `MOBILE_SYNC_TABLES`).
pub const SYNC_REPLICATED_TABLES: [&str; 8] = hermes_domain::MOBILE_SYNC_TABLES;

/// Columns every service may update: the auth middleware's "last used" stamps.
pub const AUTH_TOUCH_COLUMNS: &[(&str, &[&str])] = &[
    ("api_tokens", &["last_used_at", "updated_at"]),
    ("web_sessions", &["last_used_at"]),
];

/// The service that owns `table`.
pub fn owner_of(table: &str) -> Option<Service> {
    TABLE_OWNERS
        .iter()
        .find(|(t, _)| *t == table)
        .map(|(_, svc)| *svc)
}

/// Whether `service` may insert/update/delete rows of `table` (owner, or sync's exception).
pub fn may_write(service: Service, table: &str) -> bool {
    owner_of(table) == Some(service)
        || (service == Service::Sync && SYNC_REPLICATED_TABLES.contains(&table))
}

/// The tables `service` owns.
pub fn owned_tables(service: Service) -> impl Iterator<Item = &'static str> {
    TABLE_OWNERS
        .iter()
        .filter(move |(_, svc)| *svc == service)
        .map(|(t, _)| *t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_table_has_exactly_one_owner() {
        let mut seen = HashSet::new();
        for (table, _) in TABLE_OWNERS {
            assert!(seen.insert(*table), "{table} listed twice");
            assert!(!UNOWNED_TABLES.contains(table));
        }
        for table in SYNC_REPLICATED_TABLES {
            assert!(owner_of(table).is_some(), "{table} has no owner");
            assert!(may_write(Service::Sync, table));
        }
        assert!(may_write(Service::Todos, "tasks"));
        assert!(!may_write(Service::Todos, "goals"));
        assert!(!may_write(Service::Intelligence, "tasks"));
        assert_eq!(owned_tables(Service::Dashboards).count(), 2);
    }
}
