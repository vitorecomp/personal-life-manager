//! `hermes-kit` — what every HERMES // OS server process shares, whether it runs every domain (the
//! all-in-one monolith) or a single one (`server serve <service>`):
//!
//! - [`config`]: env helpers and the Postgres pool (`DB_MAX_CONNECTIONS`).
//! - [`migrate`]: the embedded `backend/migrations`. The monolith, `server migrate` and the split
//!   stack's platform service apply them; the other services wait for the schema (see migrate.rs).
//! - [`error`]: `ServerError` (JSON error responses) and the request-body JSON helpers.
//! - [`auth`]: PAT / web-session verification and the `/api/*` + `/mcp` auth middleware.
//! - [`request_guard`]: Host allowlist, cross-site blocking and CORS, applied in every process.
//! - [`events`]: the `SystemEvent` bus — in-process broadcast, optionally bridged over Redis
//!   pub/sub so the platform's SSE stream receives every service's events.
//! - [`health`]: `GET /healthz` (container health checks; the edge never forwards it).
//! - [`shutdown`]: graceful shutdown on SIGTERM / Ctrl+C, with a deadline.
//!
//! - [`service`]: the service processes (names, ports, internal URLs, database roles).
//! - [`ownership`]: which service may write which table; [`db_role`]: `SET ROLE svc_<name>`.
//! - [`internal`]: the service token (`plm_svc_...`) and the client services call each other with.
//!
//! The bus is generic ([`events::Bus`]): `SystemEvent`s (SSE) and `InternalEvent`s (derived-data
//! workers) travel on separate channels.

pub mod auth;
pub mod config;
pub mod db_role;
pub mod error;
pub mod events;
pub mod health;
pub mod internal;
pub mod migrate;
pub mod ownership;
pub mod request_guard;
pub mod service;
pub mod shutdown;

pub use error::{
    ServerError, ServerResult, normalize_json_payload, parse_json_bytes, parse_optional_json_bytes,
};
pub use events::{Bus, EventBus, EventBusMode, InternalBus};
pub use internal::{ServiceClient, ServiceToken};
pub use service::Service;
pub use shutdown::Shutdown;
