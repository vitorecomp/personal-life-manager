//! Gateway-backed Hermes sessions (`/api/hermes/gateway/sessions*`).
//!
//! The gateway's session store is the source of truth for transcripts, across every source
//! (`api_server`, `cli`, `telegram`, the web page, ...). The app keeps only its own metadata per
//! session in `session_meta` (pinned, folder, archived, owning knight, origin) and merges it into
//! the gateway's rows. A champion knight's sessions live in its own profile's store: calls about a
//! session owned by a champion go to that profile ([`IntelligenceService::session_target`]).
//! `hermes_sessions_index` (the `/api/hermes/sessions*` routes) stays as the legacy local archive.

use std::collections::HashMap;

use axum::body::Bytes;
use chrono::{DateTime, Duration as ChronoDuration, TimeZone, Utc};
use hermes_domain::{
    ApiError, CreateGatewaySessionRequest, ForkGatewaySessionRequest, GatewaySessionList,
    GatewaySessionView, GatewaySessionsQuery, SessionMeta, UpdateGatewaySessionRequest,
};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::gateway_client::{GatewayTarget, SessionListParams};
use crate::service::IntelligenceService;

/// `session_meta.origin` values.
pub const SESSION_ORIGINS: [&str; 7] = [
    "hermes_view",
    "frieren_popover",
    "knight_run",
    "guild",
    "council",
    "recruit",
    "external",
];

/// A gateway timestamp (epoch seconds, integer or float, or an RFC 3339 string).
pub fn parse_gateway_time(v: Option<&Value>) -> Option<DateTime<Utc>> {
    let v = v?;
    if let Some(secs) = v.as_f64() {
        if secs <= 0.0 {
            return None;
        }
        // Milliseconds slipped in as seconds would land far in the future.
        let secs = if secs > 1e11 { secs / 1000.0 } else { secs };
        return Utc
            .timestamp_millis_opt((secs * 1000.0) as i64)
            .single();
    }
    let s = v.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(n) = s.parse::<f64>() {
        return parse_gateway_time(Some(&json!(n)));
    }
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .ok()
        .or_else(|| {
            chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f")
                .ok()
                .map(|n| n.and_utc())
        })
}

fn opt_str(row: &Value, key: &str) -> Option<String> {
    row.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.trim().is_empty())
}

fn opt_i64(row: &Value, key: &str) -> Option<i64> {
    row.get(key)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
}

fn opt_bool(row: &Value, key: &str) -> bool {
    row.get(key)
        .map(|v| v.as_bool().unwrap_or_else(|| v.as_i64() == Some(1)))
        .unwrap_or(false)
}

/// A gateway session row merged with its metadata and owning knight.
pub fn session_view_from_row(
    row: &Value,
    meta: Option<&SessionMeta>,
    owner: Option<&(Uuid, String)>,
) -> Option<GatewaySessionView> {
    let id = opt_str(row, "id").or_else(|| opt_str(row, "session_id"))?;
    Some(GatewaySessionView {
        source: opt_str(row, "source"),
        title: opt_str(row, "title"),
        preview: opt_str(row, "preview"),
        model: opt_str(row, "model"),
        started_at: parse_gateway_time(row.get("started_at")),
        last_active: parse_gateway_time(row.get("last_active"))
            .or_else(|| parse_gateway_time(row.get("started_at"))),
        ended_at: parse_gateway_time(row.get("ended_at")),
        end_reason: opt_str(row, "end_reason"),
        message_count: opt_i64(row, "message_count"),
        tool_call_count: opt_i64(row, "tool_call_count"),
        input_tokens: opt_i64(row, "input_tokens"),
        output_tokens: opt_i64(row, "output_tokens"),
        estimated_cost_usd: crate::runs::session_cost_usd(row),
        parent_session_id: opt_str(row, "parent_session_id"),
        pinned: meta.map(|m| m.pinned).unwrap_or(false) || opt_bool(row, "pinned"),
        archived: meta.map(|m| m.archived).unwrap_or(false),
        folder: meta.and_then(|m| m.folder.clone()),
        owner_agent_id: owner.map(|o| o.0),
        owner_agent_slug: owner.map(|o| o.1.clone()),
        origin: meta.map(|m| m.origin.clone()),
        id,
    })
}

fn clean_folder(raw: &str) -> Result<Option<String>, ApiError> {
    let f = raw.trim();
    if f.is_empty() {
        return Ok(None);
    }
    if f.chars().count() > 120 {
        return Err(ApiError::bad_request("folder is longer than 120 characters"));
    }
    Ok(Some(f.to_string()))
}

impl IntelligenceService {
    /// `session_meta` rows of `ids`.
    pub async fn session_meta_map(
        &self,
        ids: &[String],
    ) -> Result<HashMap<String, SessionMeta>, ApiError> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let rows: Vec<SessionMeta> =
            sqlx::query_as("SELECT * FROM session_meta WHERE gateway_session_id = ANY($1)")
                .bind(ids)
                .fetch_all(&self.pool)
                .await?;
        Ok(rows
            .into_iter()
            .map(|m| (m.gateway_session_id.clone(), m))
            .collect())
    }

    /// The knight (id, slug) owning each session of `ids`: `session_meta.owner_agent_id`, else
    /// the knight whose run wrote it.
    pub async fn knight_session_owners(
        &self,
        ids: &[String],
    ) -> Result<HashMap<String, (Uuid, String)>, ApiError> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let rows: Vec<(String, Uuid, String)> = sqlx::query_as(
            r#"
            SELECT s.id, a.id, a.slug
            FROM UNNEST($1::text[]) AS s(id)
            JOIN LATERAL (
                SELECT COALESCE(
                    (SELECT m.owner_agent_id FROM session_meta m WHERE m.gateway_session_id = s.id),
                    (SELECT r.agent_id FROM agent_runs r WHERE r.gateway_session_id = s.id
                     ORDER BY r.started_at DESC LIMIT 1)
                ) AS agent_id
            ) o ON o.agent_id IS NOT NULL
            JOIN agents a ON a.id = o.agent_id
            "#,
        )
        .bind(ids)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(sid, aid, slug)| (sid, (aid, slug)))
            .collect())
    }

    /// The gateway store a session lives in: its champion owner's profile, else the main one.
    pub async fn session_target(&self, session_id: &str) -> GatewayTarget {
        let owners = self
            .knight_session_owners(&[session_id.to_string()])
            .await
            .unwrap_or_default();
        if let Some((agent_id, _)) = owners.get(session_id)
            && let Ok(agent) = self.fetch_raw_agent(*agent_id).await
            && agent.is_champion
        {
            return self.knight_gateway_target(&agent).await;
        }
        GatewayTarget::main()
    }

    /// The gateway stores to list: the main profile and every champion's.
    async fn session_stores(&self) -> Vec<GatewayTarget> {
        let mut targets = vec![GatewayTarget::main()];
        if let Ok(champions) = sqlx::query_as::<_, hermes_domain::Agent>(
            "SELECT * FROM agents WHERE is_champion AND hermes_profile IS NOT NULL ORDER BY slug",
        )
        .fetch_all(&self.pool)
        .await
        {
            for agent in champions {
                let target = self.knight_gateway_target(&agent).await;
                if target.profile.is_some() && !targets.contains(&target) {
                    targets.push(target);
                }
            }
        }
        targets
    }

    /// `GET /api/hermes/gateway/sessions`: the gateway's sessions (newest activity first) with
    /// their metadata. An unreachable gateway gives an empty list with `gateway_online: false`.
    pub async fn list_gateway_sessions(
        &self,
        query: GatewaySessionsQuery,
    ) -> Result<GatewaySessionList, ApiError> {
        let limit = query.limit.unwrap_or(50).clamp(1, 200);
        let offset = query.offset.unwrap_or(0).max(0);
        let params = SessionListParams {
            limit: Some(limit),
            offset: Some(offset),
            source: query.source.clone(),
            include_children: false,
            title: None,
        };
        let mut rows: Vec<Value> = Vec::new();
        let mut has_more = false;
        for (i, target) in self.session_stores().await.into_iter().enumerate() {
            // Champions' stores join the first page only (merging pages across stores is not
            // worth it for a handful of champions).
            if i > 0 && offset > 0 {
                break;
            }
            match self.gateway.list_sessions(&target, &params).await {
                Ok(page) => {
                    if i == 0 {
                        has_more = page.has_more;
                    }
                    rows.extend(page.data);
                }
                Err(e) if i == 0 => {
                    return Ok(GatewaySessionList {
                        data: Vec::new(),
                        limit,
                        offset,
                        has_more: false,
                        gateway_online: false,
                        error: Some(e.to_string()),
                    });
                }
                Err(e) => {
                    tracing::debug!(profile = ?target.profile, error = %e, "champion sessions unavailable")
                }
            }
        }

        let ids: Vec<String> = rows
            .iter()
            .filter_map(|r| opt_str(r, "id").or_else(|| opt_str(r, "session_id")))
            .collect();
        let metas = self.session_meta_map(&ids).await?;
        let owners = self.knight_session_owners(&ids).await?;
        let cutoff = query
            .active_minutes
            .filter(|m| *m > 0)
            .map(|m| Utc::now() - ChronoDuration::minutes(m));
        let include_archived = query.include_archived.unwrap_or(false);

        let mut data: Vec<GatewaySessionView> = rows
            .iter()
            .filter_map(|row| {
                let id = opt_str(row, "id").or_else(|| opt_str(row, "session_id"))?;
                session_view_from_row(row, metas.get(&id), owners.get(&id))
            })
            .filter(|v| include_archived || !v.archived)
            .filter(|v| match cutoff {
                Some(c) => v.last_active.is_some_and(|t| t >= c),
                None => true,
            })
            .collect();
        data.sort_by_key(|v| std::cmp::Reverse(v.last_active));
        let mut seen = std::collections::HashSet::new();
        data.retain(|v| seen.insert(v.id.clone()));

        Ok(GatewaySessionList {
            data,
            limit,
            offset,
            has_more,
            gateway_online: true,
            error: None,
        })
    }

    /// One gateway session with its metadata.
    pub async fn get_gateway_session(&self, session_id: &str) -> Result<GatewaySessionView, ApiError> {
        let target = self.session_target(session_id).await;
        let row = self
            .gateway
            .get_session(&target, session_id)
            .await
            .map_err(|e| e.to_api_error())?;
        self.view_for_row(&row).await
    }

    async fn view_for_row(&self, row: &Value) -> Result<GatewaySessionView, ApiError> {
        let id = opt_str(row, "id")
            .or_else(|| opt_str(row, "session_id"))
            .ok_or_else(|| ApiError::bad_gateway("Hermes gateway session without an id"))?;
        let ids = [id.clone()];
        let metas = self.session_meta_map(&ids).await?;
        let owners = self.knight_session_owners(&ids).await?;
        session_view_from_row(row, metas.get(&id), owners.get(&id))
            .ok_or_else(|| ApiError::bad_gateway("Hermes gateway session without an id"))
    }

    /// Writes `session_meta` for a session (creating the row).
    pub async fn upsert_session_meta(
        &self,
        session_id: &str,
        pinned: Option<bool>,
        folder: Option<Option<String>>,
        archived: Option<bool>,
        origin: Option<&str>,
    ) -> Result<SessionMeta, ApiError> {
        let origin = origin
            .map(str::trim)
            .filter(|o| SESSION_ORIGINS.contains(o))
            .unwrap_or("external");
        let (folder_set, folder_val) = match folder {
            Some(v) => (true, v),
            None => (false, None),
        };
        let meta: SessionMeta = sqlx::query_as(
            r#"
            INSERT INTO session_meta (
                gateway_session_id, pinned, folder, archived, origin, created_at, updated_at
            )
            VALUES ($1, COALESCE($2, FALSE), $4, COALESCE($5, FALSE), $6, NOW(), NOW())
            ON CONFLICT (gateway_session_id) DO UPDATE
            SET pinned = COALESCE($2, session_meta.pinned),
                folder = CASE WHEN $3 THEN $4 ELSE session_meta.folder END,
                archived = COALESCE($5, session_meta.archived),
                updated_at = NOW()
            RETURNING *
            "#,
        )
        .bind(session_id)
        .bind(pinned)
        .bind(folder_set)
        .bind(folder_val)
        .bind(archived)
        .bind(origin)
        .fetch_one(&self.pool)
        .await?;
        Ok(meta)
    }

    /// `POST /api/hermes/gateway/sessions`: a new (empty) gateway session.
    pub async fn create_gateway_session(
        &self,
        req: CreateGatewaySessionRequest,
    ) -> Result<GatewaySessionView, ApiError> {
        let mut body = json!({ "source": "api_server" });
        if let Some(title) = req.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            body["title"] = json!(title);
        }
        if let Some(id) = req.id.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            body["id"] = json!(id);
        }
        let row = self
            .gateway
            .create_session(&GatewayTarget::main(), &body)
            .await
            .map_err(|e| e.to_api_error())?;
        let id = opt_str(&row, "id")
            .ok_or_else(|| ApiError::bad_gateway("Hermes gateway created a session without an id"))?;
        let folder = match req.folder.as_deref() {
            Some(f) => Some(clean_folder(f)?),
            None => None,
        };
        self.upsert_session_meta(
            &id,
            None,
            folder,
            None,
            Some(req.origin.as_deref().unwrap_or("hermes_view")),
        )
        .await?;
        self.view_for_row(&row).await
    }

    /// `PATCH /api/hermes/gateway/sessions/{id}`.
    pub async fn update_gateway_session(
        &self,
        session_id: &str,
        req: UpdateGatewaySessionRequest,
    ) -> Result<GatewaySessionView, ApiError> {
        let target = self.session_target(session_id).await;
        let row = match req.title.as_deref() {
            Some(title) => self
                .gateway
                .patch_session(&target, session_id, &json!({ "title": title.trim() }))
                .await
                .map_err(|e| e.to_api_error())?,
            None => self
                .gateway
                .get_session(&target, session_id)
                .await
                .map_err(|e| e.to_api_error())?,
        };
        let folder = match req.folder.as_deref() {
            Some(f) => Some(clean_folder(f)?),
            None => None,
        };
        if req.pinned.is_some() || folder.is_some() || req.archived.is_some() {
            self.upsert_session_meta(session_id, req.pinned, folder, req.archived, None)
                .await?;
        }
        self.view_for_row(&row).await
    }

    /// `DELETE /api/hermes/gateway/sessions/{id}`: deletes the transcript in the gateway and the
    /// app's metadata.
    pub async fn delete_gateway_session(&self, session_id: &str) -> Result<Value, ApiError> {
        let target = self.session_target(session_id).await;
        let answer = self
            .gateway
            .delete_session(&target, session_id)
            .await
            .map_err(|e| e.to_api_error())?;
        sqlx::query("DELETE FROM session_meta WHERE gateway_session_id = $1")
            .bind(session_id)
            .execute(&self.pool)
            .await?;
        Ok(json!({ "id": session_id, "deleted": true, "gateway": answer }))
    }

    /// `GET /api/hermes/gateway/sessions/{id}/messages` (the gateway's page as is).
    pub async fn gateway_session_messages(
        &self,
        session_id: &str,
        limit: Option<i64>,
        offset: Option<i64>,
        order: Option<&str>,
    ) -> Result<Value, ApiError> {
        let target = self.session_target(session_id).await;
        self.gateway
            .session_messages(&target, session_id, limit, offset, order)
            .await
            .map_err(|e| e.to_api_error())
    }

    /// `POST /api/hermes/gateway/sessions/{id}/fork`: branches the transcript; the fork keeps
    /// the folder.
    pub async fn fork_gateway_session(
        &self,
        session_id: &str,
        req: ForkGatewaySessionRequest,
    ) -> Result<GatewaySessionView, ApiError> {
        let target = self.session_target(session_id).await;
        let mut body = json!({});
        if let Some(title) = req.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            body["title"] = json!(title);
        }
        if let Some(id) = req.id.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            body["id"] = json!(id);
        }
        let row = self
            .gateway
            .fork_session(&target, session_id, &body)
            .await
            .map_err(|e| e.to_api_error())?;
        if let Some(fork_id) = opt_str(&row, "id") {
            let parent = self
                .session_meta_map(&[session_id.to_string()])
                .await?
                .remove(session_id);
            self.upsert_session_meta(
                &fork_id,
                None,
                Some(parent.as_ref().and_then(|p| p.folder.clone())),
                None,
                Some("hermes_view"),
            )
            .await?;
        }
        self.view_for_row(&row).await
    }

    /// The gateway store a session chat's run lives in: the main profile, or the champion owning the
    /// `knight-<slug>` profile given (404 when no champion has it).
    pub async fn session_run_target(&self, profile: Option<&str>) -> Result<GatewayTarget, ApiError> {
        let Some(profile) = profile.map(str::trim).filter(|p| !p.is_empty()) else {
            return Ok(GatewayTarget::main());
        };
        if !crate::champions::is_valid_champion_profile(profile) {
            return Err(ApiError::bad_request(format!(
                "'{profile}' is not a champion profile (knight-<slug>)"
            )));
        }
        let agent = sqlx::query_as::<_, hermes_domain::Agent>(
            "SELECT * FROM agents WHERE is_champion AND hermes_profile = $1",
        )
        .bind(profile)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| ApiError::not_found(format!("No champion has the profile '{profile}'")))?;
        Ok(self.knight_gateway_target(&agent).await)
    }

    fn check_gateway_run_id(run_id: &str) -> Result<&str, ApiError> {
        let id = run_id.trim();
        if id.is_empty() || id.len() > 256 {
            return Err(ApiError::bad_request("Invalid gateway run id"));
        }
        Ok(id)
    }

    /// `POST /api/hermes/gateway/runs/{run_id}/approval`: answers the `approval.request` of a session
    /// chat's run (`/v1/runs/{run_id}/approval`); the gateway's answer as is.
    pub async fn approve_gateway_run(
        &self,
        run_id: &str,
        req: hermes_domain::RunApprovalRequest,
        profile: Option<&str>,
    ) -> Result<Value, ApiError> {
        let run_id = Self::check_gateway_run_id(run_id)?;
        let choice = crate::runs::normalize_approval_choice(&req.choice)?;
        let target = self.session_run_target(profile).await?;
        self.gateway
            .approve_run(
                &target,
                run_id,
                &choice,
                req.request_id.as_deref(),
                req.all.unwrap_or(false),
            )
            .await
            .map_err(|e| e.to_api_error())
    }

    /// `POST /api/hermes/gateway/runs/{run_id}/clarify`: answers a session chat run's
    /// `clarify.request` (`/v1/runs/{run_id}/clarify`).
    pub async fn clarify_gateway_run(
        &self,
        run_id: &str,
        req: hermes_domain::RunClarifyRequest,
        profile: Option<&str>,
    ) -> Result<Value, ApiError> {
        let run_id = Self::check_gateway_run_id(run_id)?;
        let answer = req.answer.trim();
        if answer.is_empty() {
            return Err(ApiError::bad_request("Clarify answer must not be empty"));
        }
        let target = self.session_run_target(profile).await?;
        self.gateway
            .clarify_run(&target, run_id, answer, req.request_id.as_deref())
            .await
            .map_err(|e| e.to_api_error())
    }

    /// `POST /api/hermes/gateway/runs/{run_id}/stop`: stops a session chat's run
    /// (`/v1/runs/{run_id}/stop`).
    pub async fn stop_gateway_run(&self, run_id: &str, profile: Option<&str>) -> Result<Value, ApiError> {
        let run_id = Self::check_gateway_run_id(run_id)?;
        let target = self.session_run_target(profile).await?;
        self.gateway
            .stop_run(&target, run_id)
            .await
            .map_err(|e| e.to_api_error())
    }

    /// `POST /api/hermes/gateway/sessions/{id}/chat/stream`: the gateway's SSE response, to pass
    /// through. Remembers the session as opened from the Hermes page when the app didn't know it.
    pub async fn gateway_session_chat_stream(
        &self,
        session_id: &str,
        body: Bytes,
        session_key: Option<&str>,
    ) -> Result<reqwest::Response, ApiError> {
        let target = self.session_target(session_id).await;
        let resp = self
            .gateway
            .session_chat_stream(&target, session_id, body, session_key)
            .await
            .map_err(|e| e.to_api_error())?;
        let _ = sqlx::query(
            "INSERT INTO session_meta (gateway_session_id, origin, created_at, updated_at) \
             VALUES ($1, 'hermes_view', NOW(), NOW()) ON CONFLICT (gateway_session_id) DO NOTHING",
        )
        .bind(session_id)
        .execute(&self.pool)
        .await;
        Ok(resp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gateway_times_in_seconds_millis_and_text() {
        let t = parse_gateway_time(Some(&json!(1764500000.5))).unwrap();
        assert_eq!(t.timestamp(), 1764500000);
        let t = parse_gateway_time(Some(&json!(1764500000000i64))).unwrap();
        assert_eq!(t.timestamp(), 1764500000);
        let t = parse_gateway_time(Some(&json!("2026-11-30T10:00:00Z"))).unwrap();
        assert_eq!(t.to_rfc3339(), "2026-11-30T10:00:00+00:00");
        assert!(parse_gateway_time(Some(&json!(null))).is_none());
        assert!(parse_gateway_time(Some(&json!(0))).is_none());
        assert!(parse_gateway_time(None).is_none());
    }

    #[test]
    fn rows_merge_with_meta_and_owner() {
        let row = json!({
            "id": "api_1764500000_ab12cd34", "source": "telegram", "title": "Groceries",
            "last_active": 1764500000.0, "message_count": 4, "pinned": 0,
            "estimated_cost_usd": 0.02,
        });
        let now = Utc::now();
        let meta = SessionMeta {
            gateway_session_id: "api_1764500000_ab12cd34".into(),
            pinned: true,
            folder: Some("Home".into()),
            owner_agent_id: None,
            origin: "external".into(),
            archived: false,
            created_at: now,
            updated_at: now,
        };
        let owner = (Uuid::nil(), "sir-chronos".to_string());
        let v = session_view_from_row(&row, Some(&meta), Some(&owner)).unwrap();
        assert_eq!(v.source.as_deref(), Some("telegram"));
        assert!(v.pinned);
        assert_eq!(v.folder.as_deref(), Some("Home"));
        assert_eq!(v.owner_agent_slug.as_deref(), Some("sir-chronos"));
        assert_eq!(v.message_count, Some(4));
        assert_eq!(v.estimated_cost_usd, Some(0.02));
        assert!(session_view_from_row(&json!({"title": "no id"}), None, None).is_none());
    }
}
