//! Every HTTP route, defined once in the module of the service that owns it
//! (`crate::topology::Service`). The monolith (`build_router`) merges all modules; a service
//! process (`build_service_router`) merges only its own. [`Routes`] records each path it
//! registers so the tests can check every route against the topology.

use axum::{Router, routing::MethodRouter};

use crate::{AppState, topology::Service};

pub mod courses;
pub mod dashboards;
pub mod finance;
pub mod gallery;
pub mod game;
pub mod goals;
pub mod intelligence;
pub mod internal;
pub mod platform;
pub mod routines;
pub mod servers;
pub mod sync;
pub mod todos;

/// Imports shared by the handler modules.
pub(crate) mod prelude {
    pub(crate) use std::{collections::HashMap, convert::Infallible, time::Duration};

    pub(crate) use axum::{
        Json,
        body::Bytes,
        extract::{Path as AxumPath, Query, State},
        http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
        response::{
            IntoResponse, Response,
            sse::{Event as SseEvent, KeepAlive, Sse},
        },
        routing::{delete, get, patch, post, put},
    };
    pub(crate) use chrono::{NaiveDate, Utc};
    pub(crate) use futures::stream::StreamExt;
    pub(crate) use hermes_domain::*;
    pub(crate) use hermes_intelligence::mcp::McpCallContext;
    pub(crate) use hermes_kit::{
        auth::extract_bearer_or_cookie_or_query_token,
        error::{
            ServerError, ServerResult, normalize_json_payload, parse_json_bytes,
            parse_optional_json_bytes,
        },
    };
    pub(crate) use serde_json::{Value, json};
    pub(crate) use uuid::Uuid;

    pub(crate) use super::Routes;
    pub(crate) use crate::{AppState, openapi};
}

/// A `Router<AppState>` that remembers the paths registered on it.
#[derive(Default)]
pub struct Routes {
    router: Router<AppState>,
    paths: Vec<&'static str>,
}

impl Routes {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn route(mut self, path: &'static str, method_router: MethodRouter<AppState>) -> Self {
        self.paths.push(path);
        self.router = self.router.route(path, method_router);
        self
    }

    pub fn merge(mut self, other: Routes) -> Self {
        self.paths.extend(other.paths);
        self.router = self.router.merge(other.router);
        self
    }

    pub fn paths(&self) -> &[&'static str] {
        &self.paths
    }

    pub fn into_router(self) -> Router<AppState> {
        self.router
    }
}

/// The routes owned by `service`.
pub fn for_service(service: Service) -> Routes {
    match service {
        Service::Platform => platform::routes(),
        Service::Sync => sync::routes(),
        Service::Todos => todos::routes(),
        Service::Routines => routines::routes(),
        Service::Goals => goals::routes(),
        Service::Courses => courses::routes(),
        Service::Finance => finance::routes(),
        Service::Dashboards => dashboards::routes(),
        Service::Servers => servers::routes(),
        Service::Intelligence => intelligence::routes()
            .merge(game::routes())
            .merge(gallery::routes()),
    }
}

/// Every route of every service (the monolith).
pub fn all() -> Routes {
    Service::ALL
        .into_iter()
        .fold(Routes::new(), |acc, svc| acc.merge(for_service(svc)))
}
