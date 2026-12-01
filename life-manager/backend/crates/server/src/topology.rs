//! The service topology: which process owns which paths, listens where, and runs which background
//! jobs. One definition drives `build_service_router`, `server serve <service>`, the edge proxy's
//! routing (`server caddy-routes`, committed as `infra-deploy/Caddyfile`) and the route-parity
//! tests, so they can't drift apart.
//!
//! A prefix `X` owns the path `X` itself and everything under `X/` (Caddy: `path X X/*`), never
//! `X-something`. Every route is owned by exactly one service; the platform also gets whatever no
//! prefix matches (unknown `/api/*` as JSON 404, and the web SPA).

pub use hermes_kit::Service;

/// Background work that must run in exactly one process (the owning service, or the monolith,
/// which runs all of them).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    /// Seed the operator account and register `HERMES_BOOTSTRAP_PAT` at startup.
    AdminBootstrap,
    /// Subscribe to the other services' events (the SSE stream at `/api/events/stream`).
    EventFanIn,
    /// The periodic server prober (`SERVER_PROBER_INTERVAL_SECS`).
    ServerProber,
    /// Knight cron scheduler and `SystemEvent` trigger listener (also needs remote events).
    KnightScheduler,
    /// Second-brain vault watcher (re-indexes edited notes).
    VaultWatcher,
    /// Goal rollup worker (`GoalInputsChanged` -> key results, `goals.progress_pct`).
    GoalRollups,
    /// Study-time worker (`StudyTimeChanged` -> `courses.logged_study_seconds`).
    StudyTime,
    /// Check-in note exporter (`DailyCheckinChanged` -> vault `Daily/<date>.md`).
    CheckinExport,
    /// Insert the built-in game monsters and placeholder character looks whose key is missing
    /// (never overwrites edits).
    GameAssetSeed,
    /// The character gallery's job worker (one AI character at a time, resumes after restarts).
    GalleryWorker,
    /// The market-data worker: Yahoo candles and quotes, USD/BRL, CDI/IPCA (BCB), Tesouro Direto
    /// prices, fixed-income accrual (`MARKET_REFRESH_SECS`).
    MarketData,
}

impl Role {
    pub const ALL: [Role; 11] = [
        Role::AdminBootstrap,
        Role::EventFanIn,
        Role::ServerProber,
        Role::KnightScheduler,
        Role::VaultWatcher,
        Role::GoalRollups,
        Role::StudyTime,
        Role::CheckinExport,
        Role::GameAssetSeed,
        Role::GalleryWorker,
        Role::MarketData,
    ];

    /// Whether a process with this role must receive the `SystemEvent`s other processes emit.
    pub fn needs_remote_events(self) -> bool {
        matches!(self, Role::EventFanIn | Role::KnightScheduler)
    }

    /// Whether a process with this role must receive the `InternalEvent`s other processes emit.
    pub fn needs_internal_events(self) -> bool {
        matches!(self, Role::GoalRollups | Role::StudyTime | Role::CheckinExport)
    }
}

/// The routing side of a [`Service`]: path prefixes, background roles, streaming.
pub trait ServiceTopology {
    /// The paths this service owns (see the module docs for the matching rule).
    fn prefixes(self) -> &'static [&'static str];
    /// Whether `path` falls under one of this service's prefixes.
    fn owns(self, path: &str) -> bool;
    /// Background jobs this service runs (the monolith runs [`Role::ALL`]).
    fn roles(self) -> &'static [Role];
    /// Whether the edge must stream this service's responses unbuffered (SSE: the platform's
    /// event stream, the intelligence service's chat stream and `/mcp`).
    fn streams(self) -> bool;
}

impl ServiceTopology for Service {
    fn prefixes(self) -> &'static [&'static str] {
        match self {
            Service::Platform => &[
                "/api/auth",
                "/api/events/stream",
                "/api/health",
                "/api/openapi.json",
            ],
            Service::Sync => &["/api/sync"],
            Service::Todos => &[
                "/api/projects",
                "/api/tasks",
                "/api/time",
                "/api/timer",
                "/api/time-sessions",
            ],
            Service::Routines => &[
                "/api/routines",
                "/api/ideal-week",
                "/api/routine-logs",
                "/api/routine-items",
                "/api/checkins",
                "/api/weekly-review",
                "/api/reviews",
            ],
            Service::Goals => &["/api/goals", "/api/yearly-cycles", "/api/key-results"],
            Service::Courses => &[
                "/api/courses",
                "/api/youtube",
                "/api/course-modules",
                "/api/course-lessons",
            ],
            Service::Finance => &["/api/finance"],
            Service::Dashboards => &[
                "/api/dashboards",
                "/api/widgets",
                "/api/life-score",
                "/api/telemetry/life-score",
            ],
            Service::Servers => &["/api/servers", "/api/monitor/servers"],
            Service::Intelligence => &[
                "/api/hermes",
                "/api/mcp",
                "/api/agents",
                "/api/agent-runs",
                "/api/agent-triggers",
                "/api/guild",
                "/api/quests",
                "/api/vault",
                "/api/companion",
                "/api/game",
                "/api/gallery",
                "/mcp",
            ],
        }
    }

    fn owns(self, path: &str) -> bool {
        self.prefixes().iter().any(|p| prefix_matches(p, path))
    }

    fn roles(self) -> &'static [Role] {
        match self {
            Service::Platform => &[Role::AdminBootstrap, Role::EventFanIn],
            Service::Servers => &[Role::ServerProber],
            Service::Intelligence => &[
                Role::KnightScheduler,
                Role::VaultWatcher,
                Role::GameAssetSeed,
                Role::GalleryWorker,
            ],
            Service::Goals => &[Role::GoalRollups],
            Service::Courses => &[Role::StudyTime],
            Service::Routines => &[Role::CheckinExport],
            Service::Finance => &[Role::MarketData],
            _ => &[],
        }
    }

    fn streams(self) -> bool {
        matches!(self, Service::Platform | Service::Intelligence)
    }
}


fn prefix_matches(prefix: &str, path: &str) -> bool {
    path == prefix
        || path
            .strip_prefix(prefix)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// Every service whose prefixes match `path` (exactly one for any served route).
pub fn owners_of(path: &str) -> Vec<Service> {
    Service::ALL.into_iter().filter(|s| s.owns(path)).collect()
}

/// The service that answers `path` behind the edge: its owner, else the platform (fallback).
pub fn route_target(path: &str) -> Service {
    owners_of(path)
        .into_iter()
        .next()
        .unwrap_or(Service::Platform)
}

/// Paths the edge answers with 404 itself: service-to-service endpoints and the container health
/// check.
pub const EDGE_BLOCKED_PREFIXES: &[&str] = &["/internal", "/healthz"];

/// The edge proxy's Caddyfile (`server caddy-routes`; committed as `infra-deploy/Caddyfile`).
/// Expects `PORT` (listen port) and `UP_<NAME>` (`host:port` of each service) in its environment.
pub fn caddyfile() -> String {
    let mut out = String::new();
    out.push_str(
        "# Personal Life Manager edge proxy: one LAN-facing port in front of the per-domain services.\n\
         # GENERATED by `server caddy-routes` from life-manager/backend/crates/server/src/topology.rs;\n\
         # don't edit by hand. Regenerate with:\n\
         #   cd life-manager/backend && WRITE_CADDYFILE=1 cargo test -p hermes-server committed_caddyfile\n\
         # Environment: PORT (listen port), UP_<SERVICE> (host:port of each service).\n\
         {\n\
         \tadmin off\n\
         \tauto_https off\n\
         \t# Open SSE streams would otherwise hold a restart until podman kills the container.\n\
         \tgrace_period 5s\n\
         }\n\
         \n\
         :{$PORT} {\n",
    );

    let blocked: Vec<String> = EDGE_BLOCKED_PREFIXES
        .iter()
        .flat_map(|p| matcher_paths(p))
        .collect();
    out.push_str(
        "\t# Service-to-service endpoints and container health checks never leave the host.\n",
    );
    out.push_str(&format!("\t@blocked path {}\n", blocked.join(" ")));
    out.push_str("\thandle @blocked {\n");
    out.push_str("\t\theader Content-Type application/json\n");
    out.push_str("\t\trespond `{\"error\":\"not_found\",\"message\":\"Not found\"}` 404\n");
    out.push_str("\t}\n");

    for svc in Service::ALL {
        if svc == Service::Platform {
            continue;
        }
        let paths: Vec<String> = svc
            .prefixes()
            .iter()
            .flat_map(|p| matcher_paths(p))
            .collect();
        out.push('\n');
        out.push_str(&format!("\t@{} path {}\n", svc.name(), paths.join(" ")));
        out.push_str(&format!("\thandle @{} {{\n", svc.name()));
        push_reverse_proxy(&mut out, svc);
        out.push_str("\t}\n");
    }

    let platform = Service::Platform;
    out.push('\n');
    out.push_str(&format!(
        "\t# platform: {}, unknown /api/* (JSON 404) and the web SPA.\n",
        platform.prefixes().join(", ")
    ));
    out.push_str("\thandle {\n");
    push_reverse_proxy(&mut out, platform);
    out.push_str("\t}\n");
    out.push_str("}\n");
    out
}

fn matcher_paths(prefix: &str) -> [String; 2] {
    [prefix.to_string(), format!("{prefix}/*")]
}

fn push_reverse_proxy(out: &mut String, svc: Service) {
    if svc.streams() {
        out.push_str(&format!(
            "\t\treverse_proxy {{$UP_{}}} {{\n",
            svc.env_name()
        ));
        out.push_str("\t\t\tflush_interval -1\n");
        out.push_str("\t\t}\n");
    } else {
        out.push_str(&format!("\t\treverse_proxy {{$UP_{}}}\n", svc.env_name()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixes_match_whole_segments_only() {
        assert!(Service::Todos.owns("/api/time"));
        assert!(Service::Todos.owns("/api/time/timer/start"));
        assert!(Service::Todos.owns("/api/time-sessions/active"));
        assert!(!Service::Routines.owns("/api/routinesx"));
        assert_eq!(owners_of("/api/time-sessions"), vec![Service::Todos]);
        assert_eq!(route_target("/dashboard"), Service::Platform);
        assert_eq!(route_target("/api/nope"), Service::Platform);
        assert_eq!(route_target("/mcp"), Service::Intelligence);
    }

    #[test]
    fn names_ports_and_roles_are_consistent() {
        let mut ports: Vec<u16> = Service::ALL.iter().map(|s| s.base_port()).collect();
        ports.dedup();
        assert_eq!(ports, (8101..=8110).collect::<Vec<_>>());
        for svc in Service::ALL {
            assert_eq!(Service::parse(svc.name()), Some(svc));
        }
        assert_eq!(Service::parse(" TODOS "), Some(Service::Todos));
        assert_eq!(Service::parse("monolith"), None);
        // Every background role runs in exactly one service.
        for role in Role::ALL {
            let runners: Vec<Service> = Service::ALL
                .into_iter()
                .filter(|s| s.roles().contains(&role))
                .collect();
            assert_eq!(runners.len(), 1, "{role:?} runs in {runners:?}");
        }
        let total: u32 = Service::ALL
            .iter()
            .map(|s| s.default_db_max_connections())
            .sum();
        assert_eq!(total, 47);
        // No two services claim overlapping prefixes.
        for svc in Service::ALL {
            for prefix in svc.prefixes() {
                assert_eq!(owners_of(prefix), vec![svc], "prefix {prefix}");
            }
        }
    }
}
