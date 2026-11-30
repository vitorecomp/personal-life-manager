//! Guards against attacks that come through the operator's own browser, not the LAN:
//!
//! - **Host allowlist** (DNS rebinding): a website whose domain is re-pointed at the server's LAN or
//!   loopback IP is "same-origin" with itself, so CORS can't stop it. Its requests still carry its
//!   own name in `Host`, so only names that can't come from the public internet are answered: IP
//!   literals, `localhost`, single-label LAN names (`nas`), local-only suffixes (`.local`, `.lan`,
//!   `.home`, `.internal`, `.home.arpa`, `.localhost`), the host of `PUBLIC_BASE_URL`, and whatever
//!   `ALLOWED_HOSTS` lists (comma-separated; `.example.com` also allows subdomains, `*` disables
//!   the check).
//! - **Cross-site request blocking** (CSRF): request bodies are parsed whatever their
//!   `Content-Type`, so a CORS-"simple" `text/plain` POST from any page would run without a
//!   preflight. Browser requests from other sites are rejected unless their `Origin` is allowed;
//!   plain top-level navigations (links, bookmarks) still work.
//! - **CORS allowlist**: only the mobile companion's origins (plus `CORS_ALLOWED_ORIGINS`) may read
//!   responses cross-origin. The web SPA is same-origin (served by hermes-server, or behind the
//!   edge proxy, or proxied by the Vite dev server), so it needs no CORS.
//!
//! LAN clients without a browser (the phone's native HTTP, curl, the Hermes agent on `/mcp`) send
//! no `Origin`/`Sec-Fetch-*` headers and are not affected; no login is required.

use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Arc;

use axum::{
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use hermes_domain::ApiError;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};

pub use crate::config::parse_env_list;
use crate::error::ServerError;

/// Origins always allowed for CORS: the Capacitor companion app (`capacitor://localhost` on iOS,
/// `http://localhost` with the Android `androidScheme: 'http'`, `https://localhost` otherwise) and
/// the companion's Vite dev server / static preview opened in a desktop browser on this machine
/// (`apps/mobile` on :5174, and :4174 as used by the e2e harness).
pub const DEFAULT_CORS_ALLOWED_ORIGINS: &[&str] = &[
    "capacitor://localhost",
    "http://localhost",
    "https://localhost",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
    "http://localhost:4174",
    "http://127.0.0.1:4174",
];

/// Host suffixes that public DNS never hands out, so a rebinding attacker can't use them.
const LOCAL_ONLY_HOST_SUFFIXES: &[&str] = &[
    ".localhost",
    ".local",
    ".lan",
    ".home",
    ".internal",
    ".home.arpa",
];

#[derive(Debug, Clone, Default)]
pub struct RequestGuardPolicy {
    allow_any_host: bool,
    allowed_hosts: Vec<String>,
    allowed_host_suffixes: Vec<String>,
    allow_any_origin: bool,
    allowed_origins: Vec<String>,
}

/// `host[:port]` (or `[v6][:port]`) -> lowercase host without port or trailing dot. IPv6 literals
/// keep their brackets.
fn normalize_host(raw: &str) -> String {
    let h = raw.trim();
    let host = if h.starts_with('[') {
        match h.find(']') {
            Some(end) => &h[..=end],
            None => h,
        }
    } else {
        match h.rsplit_once(':') {
            Some((name, port)) if port.chars().all(|c| c.is_ascii_digit()) => name,
            _ => h,
        }
    };
    host.trim_end_matches('.').to_ascii_lowercase()
}

/// Host of a URL such as `http://user@nas.lan:8080/path` -> `nas.lan`.
fn url_host(url: &str) -> Option<String> {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let authority = authority.rsplit_once('@').map_or(authority, |(_, a)| a);
    let host = normalize_host(authority);
    (!host.is_empty()).then_some(host)
}

fn normalize_origin(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn is_ip_literal(host: &str) -> bool {
    if let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        let without_zone = inner.split('%').next().unwrap_or(inner);
        return without_zone.parse::<Ipv6Addr>().is_ok();
    }
    host.parse::<Ipv4Addr>().is_ok()
}

impl RequestGuardPolicy {
    /// `allowed_hosts`: extra Host names (`ALLOWED_HOSTS`); `public_base_url`: `PUBLIC_BASE_URL`;
    /// `extra_origins`: extra CORS origins (`CORS_ALLOWED_ORIGINS`).
    pub fn new(allowed_hosts: &[String], public_base_url: &str, extra_origins: &[String]) -> Self {
        let mut policy = Self::default();
        let host_entries = allowed_hosts
            .iter()
            .map(String::as_str)
            .chain(std::iter::once(public_base_url));
        for entry in host_entries {
            let entry = entry.trim();
            if entry.is_empty() {
                continue;
            }
            if entry == "*" {
                policy.allow_any_host = true;
            } else if let Some(suffix) = entry.strip_prefix('.') {
                policy
                    .allowed_host_suffixes
                    .push(format!(".{}", normalize_host(suffix)));
            } else if let Some(host) = url_host(entry) {
                policy.allowed_hosts.push(host);
            }
        }

        for origin in DEFAULT_CORS_ALLOWED_ORIGINS
            .iter()
            .copied()
            .chain(extra_origins.iter().map(String::as_str))
        {
            if origin.trim() == "*" {
                policy.allow_any_origin = true;
            } else if !origin.trim().is_empty() {
                policy.allowed_origins.push(normalize_origin(origin));
            }
        }
        policy
    }

    /// Whether a `Host` header value (port ignored) may be served.
    pub fn host_allowed(&self, raw_host: &str) -> bool {
        let host = normalize_host(raw_host);
        if host.is_empty() || self.allow_any_host || is_ip_literal(&host) {
            return true;
        }
        host == "localhost"
            || !host.contains('.')
            || LOCAL_ONLY_HOST_SUFFIXES.iter().any(|s| host.ends_with(s))
            || self.allowed_hosts.contains(&host)
            || self
                .allowed_host_suffixes
                .iter()
                .any(|s| host.ends_with(s.as_str()) || host == s[1..])
    }

    /// Whether `origin` may make cross-origin requests (CORS) to the API.
    pub fn origin_allowed(&self, origin: &str) -> bool {
        if self.allow_any_origin {
            return true;
        }
        let origin = normalize_origin(origin);
        self.allowed_origins.contains(&origin)
    }

    /// Whether a browser request may reach the handlers (CSRF / cross-site guard).
    pub fn browser_request_allowed(
        &self,
        method: &Method,
        headers: &HeaderMap,
        host: Option<&str>,
    ) -> bool {
        // CORS preflights are answered by the CORS layer and never reach a handler.
        if method == Method::OPTIONS {
            return true;
        }
        let header_str = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
        let origin = header_str(header::ORIGIN.as_str()).map(str::trim);
        if origin.is_some_and(|o| self.origin_allowed(o)) {
            return true;
        }
        let safe_method = method == Method::GET || method == Method::HEAD;

        match header_str("sec-fetch-site") {
            Some("same-origin") | Some("none") => true,
            // `cross-site`, or `same-site` (another port on this machine, e.g. another local web
            // app): only plain top-level navigations, so links and bookmarks keep working.
            Some(_) => {
                safe_method
                    && header_str("sec-fetch-mode") == Some("navigate")
                    && matches!(header_str("sec-fetch-dest"), Some("document") | None)
            }
            // No Fetch Metadata: not a browser (no Origin either), or an older browser, where the
            // Origin must match the Host for anything that can change state.
            None => match origin {
                None => true,
                Some(o) => {
                    safe_method
                        || host.is_some_and(|h| {
                            o.split_once("://").is_some_and(|(_, authority)| {
                                authority
                                    .trim_end_matches('/')
                                    .eq_ignore_ascii_case(h.trim())
                            })
                        })
                }
            },
        }
    }

    pub fn cors_layer(self: &Arc<Self>) -> CorsLayer {
        let allow_origin = if self.allow_any_origin {
            AllowOrigin::any()
        } else {
            let policy = Arc::clone(self);
            AllowOrigin::predicate(move |origin: &HeaderValue, _| {
                origin.to_str().is_ok_and(|o| policy.origin_allowed(o))
            })
        };
        CorsLayer::new()
            .allow_origin(allow_origin)
            .allow_methods(Any)
            .allow_headers(Any)
            .expose_headers([
                header::HeaderName::from_static("mcp-session-id"),
                header::CONTENT_TYPE,
            ])
    }
}

/// The `Host` a request was sent to: the `Host` header, else the URI authority (HTTP/2).
/// `Err(())` when the header isn't valid text.
fn request_host(req: &Request) -> Result<Option<String>, ()> {
    if let Some(value) = req.headers().get(header::HOST) {
        return value.to_str().map(|s| Some(s.to_string())).map_err(|_| ());
    }
    Ok(req.uri().authority().map(|a| a.as_str().to_string()))
}

/// Applied to every route (`/api/*`, `/mcp`, static SPA, `/healthz`), outside the CORS layer, in
/// every process: the edge proxy passes `Host`, `Origin` and `Sec-Fetch-*` through unchanged.
pub async fn request_guard_middleware(
    State(policy): State<Arc<RequestGuardPolicy>>,
    req: Request,
    next: Next,
) -> Response {
    let host = match request_host(&req) {
        Ok(host) => host,
        Err(()) => {
            return ServerError(ApiError::bad_request("Invalid Host header")).into_response();
        }
    };

    if let Some(ref h) = host
        && !policy.host_allowed(h)
    {
        tracing::warn!(host = %h, path = %req.uri().path(), "Rejected request for a host that is not allowed");
        return ServerError(ApiError::forbidden(format!(
            "Host '{h}' is not allowed. Personal Life Manager answers to IP addresses, localhost, \
             single-label LAN names and .local/.lan/.home/.internal/.home.arpa names \
             (DNS-rebinding guard). To reach it through this name, add it to ALLOWED_HOSTS \
             (comma-separated) in .env and recreate the server containers."
        )))
        .into_response();
    }

    if !policy.browser_request_allowed(req.method(), req.headers(), host.as_deref()) {
        let origin = req
            .headers()
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("(none)")
            .to_string();
        tracing::warn!(origin = %origin, path = %req.uri().path(), method = %req.method(), "Rejected cross-site browser request");
        return ServerError(ApiError::forbidden(format!(
            "Cross-site request blocked (origin '{origin}'). Pages from other sites can't call the \
             Personal Life Manager API. To allow a trusted origin, add it to CORS_ALLOWED_ORIGINS \
             (comma-separated) in .env and recreate the server containers."
        )))
        .into_response();
    }

    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy() -> RequestGuardPolicy {
        RequestGuardPolicy::new(
            &["hermes.example.com".to_string(), ".ts.net".to_string()],
            "http://my-box.example.org:8080",
            &["https://phone.example".to_string()],
        )
    }

    #[test]
    fn host_allowlist_accepts_local_names_and_rejects_public_ones() {
        let p = policy();
        for ok in [
            "127.0.0.1",
            "127.0.0.1:8080",
            "192.168.1.20:18080",
            "[::1]:8080",
            "[fe80::1%25eth0]",
            "localhost",
            "localhost:5173",
            "LOCALHOST.",
            "nas",
            "nas:8080",
            "pc.local",
            "pc.lan:8080",
            "router.home",
            "box.internal",
            "box.home.arpa",
            "app.localhost",
            "hermes.example.com:443",
            "my-box.example.org",
            "machine.tailnet-abc.ts.net",
            "",
        ] {
            assert!(p.host_allowed(ok), "{ok} should be allowed");
        }
        for bad in [
            "evil.com",
            "evil.com:8080",
            "127.0.0.1.nip.io",
            "local.evil.com",
            "evil-lan.com",
            "sub.hermes.example.com",
            "example.org",
        ] {
            assert!(!p.host_allowed(bad), "{bad} should be rejected");
        }
        assert!(RequestGuardPolicy::new(&["*".to_string()], "", &[]).host_allowed("evil.com"));
    }

    #[test]
    fn cross_site_guard_blocks_foreign_browser_requests_only() {
        let p = policy();
        let headers = |pairs: &[(&'static str, &str)]| {
            let mut h = HeaderMap::new();
            for (k, v) in pairs {
                h.insert(*k, HeaderValue::from_str(v).unwrap());
            }
            h
        };
        let host = Some("192.168.1.20:8080");

        // Non-browser clients (no Origin, no Fetch Metadata) pass.
        assert!(p.browser_request_allowed(&Method::POST, &HeaderMap::new(), host));
        // Same-origin SPA and Vite dev proxy (Sec-Fetch-Site from the browser's point of view).
        assert!(p.browser_request_allowed(
            &Method::POST,
            &headers(&[
                ("origin", "http://localhost:5173"),
                ("sec-fetch-site", "same-origin")
            ]),
            host
        ));
        // Mobile companion origins.
        assert!(p.browser_request_allowed(
            &Method::POST,
            &headers(&[
                ("origin", "capacitor://localhost"),
                ("sec-fetch-site", "cross-site")
            ]),
            host
        ));
        assert!(p.browser_request_allowed(
            &Method::DELETE,
            &headers(&[
                ("origin", "HTTPS://PHONE.EXAMPLE/"),
                ("sec-fetch-site", "cross-site")
            ]),
            host
        ));
        // A malicious page: no-cors text/plain POST, fetch GET, iframe, other local app.
        assert!(!p.browser_request_allowed(
            &Method::POST,
            &headers(&[
                ("origin", "https://evil.com"),
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "no-cors")
            ]),
            host
        ));
        assert!(!p.browser_request_allowed(
            &Method::GET,
            &headers(&[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "no-cors"),
                ("sec-fetch-dest", "image")
            ]),
            host
        ));
        assert!(!p.browser_request_allowed(
            &Method::GET,
            &headers(&[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "iframe")
            ]),
            host
        ));
        assert!(!p.browser_request_allowed(
            &Method::POST,
            &headers(&[
                ("origin", "http://127.0.0.1:3010"),
                ("sec-fetch-site", "same-site")
            ]),
            host
        ));
        // Top-level navigation from a link on another site still opens the SPA.
        assert!(p.browser_request_allowed(
            &Method::GET,
            &headers(&[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document")
            ]),
            host
        ));
        // Older browsers without Fetch Metadata: Origin must match Host for writes.
        assert!(p.browser_request_allowed(
            &Method::POST,
            &headers(&[("origin", "http://192.168.1.20:8080")]),
            host
        ));
        assert!(!p.browser_request_allowed(
            &Method::POST,
            &headers(&[("origin", "https://evil.com")]),
            host
        ));
        assert!(!p.browser_request_allowed(&Method::POST, &headers(&[("origin", "null")]), host));
        // Preflights are left to the CORS layer.
        assert!(p.browser_request_allowed(
            &Method::OPTIONS,
            &headers(&[
                ("origin", "https://evil.com"),
                ("sec-fetch-site", "cross-site")
            ]),
            host
        ));
    }
}
