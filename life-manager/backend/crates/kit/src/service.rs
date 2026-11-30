//! The HERMES // OS service processes: names, ports, how they reach each other and which database
//! role they run as. The routing side (path prefixes, edge proxy, background roles) lives in
//! `hermes-server`'s `topology` module.

use std::fmt;

/// One HERMES // OS service process (`server serve <name>`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Service {
    Platform,
    Sync,
    Todos,
    Routines,
    Goals,
    Courses,
    Finance,
    Dashboards,
    Servers,
    Intelligence,
}

impl Service {
    pub const ALL: [Service; 10] = [
        Service::Platform,
        Service::Sync,
        Service::Todos,
        Service::Routines,
        Service::Goals,
        Service::Courses,
        Service::Finance,
        Service::Dashboards,
        Service::Servers,
        Service::Intelligence,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Service::Platform => "platform",
            Service::Sync => "sync",
            Service::Todos => "todos",
            Service::Routines => "routines",
            Service::Goals => "goals",
            Service::Courses => "courses",
            Service::Finance => "finance",
            Service::Dashboards => "dashboards",
            Service::Servers => "servers",
            Service::Intelligence => "intelligence",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let wanted = raw.trim().to_ascii_lowercase();
        Self::ALL.into_iter().find(|s| s.name() == wanted)
    }

    /// Upper-case name used in env keys: `UP_<NAME>` (edge upstreams), `SVC_<NAME>_URL`.
    pub fn env_name(self) -> String {
        self.name().to_ascii_uppercase()
    }

    /// Listen port before `PORT_PREFIX` (8101-8110).
    pub fn base_port(self) -> u16 {
        8101 + Self::ALL.iter().position(|s| *s == self).unwrap_or(0) as u16
    }

    /// The `NOLOGIN` Postgres role this service runs as (`SET ROLE`, see [`crate::db_role`]):
    /// write access to the tables it owns ([`crate::ownership`]), read access to every table.
    pub fn db_role(self) -> String {
        format!("svc_{}", self.name())
    }

    /// Pool size when `DB_MAX_CONNECTIONS` isn't set. 47 for all ten together, under Postgres'
    /// default `max_connections = 100` with room for the e2e runs, psql and a monolith.
    pub fn default_db_max_connections(self) -> u32 {
        match self {
            Service::Platform | Service::Sync | Service::Finance => 4,
            Service::Servers => 3,
            Service::Todos | Service::Intelligence => 6,
            Service::Routines | Service::Goals | Service::Courses | Service::Dashboards => 5,
        }
    }

    /// The port `server serve <service>` listens on: `HERMES_SERVICE_PORT` when set, else
    /// `PORT_PREFIX` followed by the base port (`PORT_PREFIX=1` -> 18103 for todos). `PORT` is
    /// ignored on purpose: it is the edge's (or the monolith's) port, and `.env` sets it.
    pub fn listen_port(self) -> u16 {
        if let Some(port) =
            crate::config::env_trimmed("HERMES_SERVICE_PORT").and_then(|v| v.parse::<u16>().ok())
        {
            return port;
        }
        let prefix = crate::config::env_trimmed("PORT_PREFIX").unwrap_or_default();
        format!("{prefix}{}", self.base_port())
            .parse::<u16>()
            .unwrap_or_else(|_| self.base_port())
    }

    /// Base URL other processes use to reach this service: `SVC_<NAME>_URL`, else `UP_<NAME>`
    /// (the edge's `host:port` upstream), else `http://127.0.0.1:<PORT_PREFIX><base port>`.
    pub fn internal_url(self) -> String {
        let name = self.env_name();
        if let Some(url) = crate::config::env_trimmed(&format!("SVC_{name}_URL")) {
            return url.trim_end_matches('/').to_string();
        }
        if let Some(addr) = crate::config::env_trimmed(&format!("UP_{name}")) {
            return if addr.contains("://") {
                addr.trim_end_matches('/').to_string()
            } else {
                format!("http://{addr}")
            };
        }
        let prefix = crate::config::env_trimmed("PORT_PREFIX").unwrap_or_default();
        format!("http://127.0.0.1:{prefix}{}", self.base_port())
    }
}

impl fmt::Display for Service {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_ports_and_roles() {
        for svc in Service::ALL {
            assert_eq!(Service::parse(svc.name()), Some(svc));
            assert_eq!(svc.db_role(), format!("svc_{}", svc.name()));
        }
        assert_eq!(Service::Todos.base_port(), 8103);
        assert_eq!(Service::Intelligence.base_port(), 8110);
    }
}
