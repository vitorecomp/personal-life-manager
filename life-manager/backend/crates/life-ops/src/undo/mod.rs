//! Undo of MCP mutations, applied by the domain that owns the changed rows.
//!
//! The intelligence service records each mutation's undo snapshot (`mcp_undo_actions`) and, when
//! the operator undoes it, sends `{undo_kind, undo_payload}` to [`undo_owner`]'s service
//! (`POST /internal/undo`; in-process in the monolith). Each domain module lists the kinds it
//! applies (`KINDS`) next to the code applying them, so the owner map can't drift from the code.

use hermes_domain::error::ApiError;
use hermes_kit::Service;
use serde_json::Value;

use crate::LifeOpsService;

pub mod courses;
pub mod dashboards;
pub mod finance;
pub mod goals;
pub mod routines;
pub mod servers;
pub mod todos;

/// Every undo kind, grouped by the service that applies it.
pub const KINDS_BY_OWNER: &[(Service, &[&str])] = &[
    (Service::Dashboards, dashboards::KINDS),
    (Service::Todos, todos::KINDS),
    (Service::Routines, routines::KINDS),
    (Service::Goals, goals::KINDS),
    (Service::Courses, courses::KINDS),
    (Service::Finance, finance::KINDS),
    (Service::Servers, servers::KINDS),
];

/// The service that applies `undo_kind`.
pub fn undo_owner(undo_kind: &str) -> Option<Service> {
    KINDS_BY_OWNER
        .iter()
        .find(|(_, kinds)| kinds.contains(&undo_kind))
        .map(|(svc, _)| *svc)
}

impl LifeOpsService {
    /// Reverts one MCP mutation (`undo_kind` must belong to a domain this process owns).
    pub async fn apply_undo(&self, undo_kind: &str, payload: &Value) -> Result<(), ApiError> {
        match undo_owner(undo_kind) {
            Some(Service::Dashboards) => dashboards::apply(self, undo_kind, payload).await,
            Some(Service::Todos) => todos::apply(self, undo_kind, payload).await,
            Some(Service::Routines) => routines::apply(self, undo_kind, payload).await,
            Some(Service::Goals) => goals::apply(self, undo_kind, payload).await,
            Some(Service::Courses) => courses::apply(self, undo_kind, payload).await,
            Some(Service::Finance) => finance::apply(self, undo_kind, payload).await,
            Some(Service::Servers) => servers::apply(self, undo_kind, payload).await,
            _ => Err(ApiError::internal(format!(
                "Unsupported undo_kind '{undo_kind}'"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Every kind a tool can record has exactly one owner, and every owner's module handles the
    /// kinds it claims (each kind appears as a match arm in that module's source).
    #[test]
    fn every_undo_kind_has_exactly_one_owner_that_handles_it() {
        let mut seen = HashSet::new();
        for (_, kinds) in KINDS_BY_OWNER {
            for kind in *kinds {
                assert!(seen.insert(*kind), "undo kind {kind} has two owners");
            }
        }

        let tools_src = include_str!("../mcp_tools.rs");
        let produced: HashSet<&str> = tools_src
            .match_indices("undo_kind: \"")
            .map(|(i, m)| {
                let rest = &tools_src[i + m.len()..];
                &rest[..rest.find('"').unwrap()]
            })
            .collect();
        assert!(
            produced.len() >= 25,
            "found only {} undo kinds",
            produced.len()
        );
        for kind in &produced {
            assert!(
                undo_owner(kind).is_some(),
                "MCP tools record undo kind `{kind}` but no domain applies it"
            );
        }
        for kind in &seen {
            assert!(
                produced.contains(kind),
                "undo kind `{kind}` is never recorded"
            );
        }

        let sources: &[(Service, &str)] = &[
            (Service::Dashboards, include_str!("dashboards.rs")),
            (Service::Todos, include_str!("todos.rs")),
            (Service::Routines, include_str!("routines.rs")),
            (Service::Goals, include_str!("goals.rs")),
            (Service::Courses, include_str!("courses.rs")),
            (Service::Finance, include_str!("finance.rs")),
            (Service::Servers, include_str!("servers.rs")),
        ];
        for (owner, kinds) in KINDS_BY_OWNER {
            let src = sources.iter().find(|(s, _)| s == owner).unwrap().1;
            for kind in *kinds {
                assert!(
                    src.contains(&format!("\"{kind}\" =>")),
                    "{owner}'s undo module claims `{kind}` but has no arm for it"
                );
            }
        }
    }
}
