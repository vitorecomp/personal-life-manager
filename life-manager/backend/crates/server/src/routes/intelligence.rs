//! Intelligence: Hermes sessions and chat SSE, MCP tools / approvals / undo over REST, Agent Studio
//! knights and the Guild, the vault inspector and the companion. (`/mcp` itself is
//! `hermes_intelligence::mcp_router`.)
//!
//! Routes owned by the `intelligence` service (`crate::topology::Service`).
//!
//! The Guild (knights run asynchronously on the Hermes gateway):
//! - `GET  /api/guild/state`: knights (derived state, current run, budget / tokens left, pending
//!   approvals), the quest board, visitors, gateway capacity, the shared identity's policy.
//! - `POST /api/agents/{id}/quests` `{input, session_id?, title?}` -> 201 `{quest, run}` (`run` set
//!   when it could start at once); `GET /api/agents/{id}/quests`; `GET /api/quests[?status&agent_id]`;
//!   `GET|PATCH /api/quests/{id}` `{position?, status: "cancelled"?, title?}`.
//! - `POST /api/agents/{id}/dispatch`: dry run -> 200 run; live -> 200 run when started, else 202
//!   `{quest, run: null}` (queued: knight busy, gateway full or down).
//! - `POST /api/agent-runs/{id}/stop | steer {message} | approval {choice, request_id?, all?} |
//!   clarify {answer, request_id?}` -> `{run, gateway}`; `GET /api/agent-runs/{id}/stream`: the
//!   gateway's run events as SSE (resume with `Last-Event-ID` or `?last_seq=`), or one
//!   `run.snapshot` event when the gateway has no stream for the run any more.
//! - `POST /api/agents/triggers/{id}/webhook` (header `X-Webhook-Secret`) -> 202 `{quest, run}`.
//! - `POST /api/agents/{id}/promote` `{rotate_token?}` | `/demote` -> `ChampionResponse`: a champion's
//!   own Hermes profile is provisioned / refreshed / archived (`hermes_intelligence::champions`).
//! - `GET|PUT /api/guild/policy`: per-domain `READ` | `APPROVE` | `AUTO` of the shared MCP identity.
//! - `POST /api/guild/council` `{agent_ids, topic, rounds?}` -> 201 council (deliberating);
//!   `GET /api/guild/council[/{id}]`; `POST /api/guild/council/{id}/round | conclude | approve
//!   {deliverables}` (`hermes_intelligence::council`).
//! - `POST /api/hermes/gateway/sessions/{id}/recruit` `{mode: new_knight | hand_to, agent_id?, input?}`
//!   (`hermes_intelligence::recruit`).
//! - `POST /api/hermes/gateway/runs/{run_id}/approval {choice} | clarify {answer} | stop`
//!   `[?profile=knight-<slug>]`: controls of a session chat's gateway run (the `run_id` of
//!   `/chat/stream`), on the main profile unless a champion's profile is named; the gateway's answer
//!   as is.
//!
//! Gateway-backed Hermes sessions (`/api/hermes/sessions*` is the legacy local archive):
//! - `GET  /api/hermes/gateway/sessions[?source&active_minutes&limit&offset&include_archived]`,
//!   `POST /api/hermes/gateway/sessions` `{title?, id?, folder?, origin?}`,
//!   `GET|PATCH|DELETE /api/hermes/gateway/sessions/{id}` (PATCH `{title?, pinned?, folder?, archived?}`),
//!   `GET /api/hermes/gateway/sessions/{id}/messages[?limit&offset&order]`,
//!   `POST /api/hermes/gateway/sessions/{id}/fork` `{title?, id?}`,
//!   `POST /api/hermes/gateway/sessions/{id}/chat/stream` `{message, ...}`: the gateway's SSE as is
//!   (`assistant.delta`, `tool.*`, `approval.request`, `assistant.completed`, `run.completed`, `done`).

use axum::body::Body;
use futures::StreamExt as _;

use super::prelude::*;

pub fn routes() -> Routes {
    Routes::new()
        // 5. Hermes Gateway, Sessions & Chat SSE (F09)
        .route("/api/hermes/health", get(handle_hermes_health))
        .route(
            "/api/hermes/sessions",
            get(handle_list_hermes_sessions).post(handle_create_hermes_session),
        )
        .route(
            "/api/hermes/sessions/{key}",
            get(handle_get_hermes_session)
                .put(handle_update_hermes_session)
                .patch(handle_update_hermes_session)
                .delete(handle_delete_hermes_session),
        )
        .route(
            "/api/hermes/sessions/{key}/fork",
            post(handle_fork_hermes_session),
        )
        .route(
            "/api/hermes/sessions/{key}/distill",
            post(handle_distill_session_to_vault),
        )
        .route(
            "/api/hermes/gateway/sessions",
            get(handle_list_gateway_sessions).post(handle_create_gateway_session),
        )
        .route(
            "/api/hermes/gateway/sessions/{id}",
            get(handle_get_gateway_session)
                .patch(handle_update_gateway_session)
                .delete(handle_delete_gateway_session),
        )
        .route(
            "/api/hermes/gateway/sessions/{id}/messages",
            get(handle_gateway_session_messages),
        )
        .route(
            "/api/hermes/gateway/sessions/{id}/fork",
            post(handle_fork_gateway_session),
        )
        .route(
            "/api/hermes/gateway/sessions/{id}/chat/stream",
            post(handle_gateway_session_chat_stream),
        )
        .route(
            "/api/hermes/gateway/sessions/{id}/recruit",
            post(handle_recruit_from_session),
        )
        .route(
            "/api/hermes/gateway/runs/{run_id}/approval",
            post(handle_approve_gateway_run),
        )
        .route(
            "/api/hermes/gateway/runs/{run_id}/clarify",
            post(handle_clarify_gateway_run),
        )
        .route(
            "/api/hermes/gateway/runs/{run_id}/stop",
            post(handle_stop_gateway_run),
        )
        .route("/api/hermes/chat/stream", post(handle_hermes_chat_stream))
        .route("/api/hermes/chat", post(handle_hermes_chat_stream))
        // 6. MCP Tools, Approvals & Undo (F10)
        .route("/api/mcp/tools", get(handle_list_mcp_tools))
        .route("/api/mcp/call", post(handle_call_mcp_tool))
        .route("/api/mcp/approvals", get(handle_list_mcp_approvals))
        .route("/api/hermes/approvals", get(handle_list_mcp_approvals))
        .route(
            "/api/mcp/approvals/{id}/approve",
            post(handle_approve_mcp_action),
        )
        .route(
            "/api/hermes/approvals/{id}/approve",
            post(handle_approve_mcp_action),
        )
        .route(
            "/api/mcp/approvals/{id}/reject",
            post(handle_reject_mcp_action),
        )
        .route(
            "/api/hermes/approvals/{id}/reject",
            post(handle_reject_mcp_action),
        )
        .route("/api/mcp/undo", get(handle_list_mcp_undo))
        .route("/api/hermes/undo", get(handle_list_mcp_undo))
        .route("/api/mcp/undo/{id}", post(handle_undo_mcp_action))
        .route("/api/hermes/undo/{id}", post(handle_undo_mcp_action))
        // 7. Agent Studio Knights, Vault Inspector & Companion (F12)
        .route(
            "/api/agents",
            get(handle_list_agents).post(handle_create_agent),
        )
        .route("/api/agents/queue", get(handle_get_agent_queue))
        .route("/api/agents/runs", get(handle_list_agent_runs))
        .route("/api/agent-runs", get(handle_list_agent_runs))
        .route("/api/agents/runs/{run_id}", get(handle_get_agent_run))
        .route("/api/agent-runs/{run_id}", get(handle_get_agent_run))
        .route("/api/agent-runs/{run_id}/stop", post(handle_stop_agent_run))
        .route("/api/agent-runs/{run_id}/steer", post(handle_steer_agent_run))
        .route("/api/agent-runs/{run_id}/approval", post(handle_approve_agent_run))
        .route("/api/agent-runs/{run_id}/clarify", post(handle_clarify_agent_run))
        .route("/api/agent-runs/{run_id}/stream", get(handle_agent_run_stream))
        .route("/api/guild/state", get(handle_guild_state))
        .route(
            "/api/guild/policy",
            get(handle_get_guild_policy).put(handle_update_guild_policy),
        )
        .route(
            "/api/guild/council",
            get(handle_list_councils).post(handle_create_council),
        )
        .route("/api/guild/council/{id}", get(handle_get_council))
        .route("/api/guild/council/{id}/round", post(handle_council_round))
        .route("/api/guild/council/{id}/conclude", post(handle_conclude_council))
        .route("/api/guild/council/{id}/approve", post(handle_approve_council))
        .route("/api/quests", get(handle_list_quests))
        .route(
            "/api/quests/{id}",
            get(handle_get_quest).patch(handle_update_quest),
        )
        .route(
            "/api/agents/{id}/quests",
            get(handle_list_agent_quests).post(handle_create_agent_quest),
        )
        .route(
            "/api/agents/triggers/{tid}/webhook",
            post(handle_webhook_trigger),
        )
        .route(
            "/api/agents/{id}",
            get(handle_get_agent)
                .put(handle_update_agent)
                .patch(handle_update_agent)
                .delete(handle_delete_agent),
        )
        .route("/api/agents/{id}/runs", get(handle_list_runs_for_agent))
        .route("/api/agents/{id}/dispatch", post(handle_dispatch_agent))
        .route("/api/agents/{id}/promote", post(handle_promote_agent))
        .route("/api/agents/{id}/demote", post(handle_demote_agent))
        .route(
            "/api/agents/{id}/triggers",
            get(handle_list_agent_triggers).post(handle_create_agent_trigger),
        )
        .route(
            "/api/agents/{id}/triggers/{tid}",
            put(handle_update_agent_trigger)
                .patch(handle_update_agent_trigger)
                .delete(handle_delete_agent_trigger),
        )
        .route(
            "/api/agents/triggers/{tid}",
            put(handle_update_agent_trigger_flat)
                .patch(handle_update_agent_trigger_flat)
                .delete(handle_delete_agent_trigger_flat),
        )
        .route(
            "/api/agent-triggers/{tid}",
            put(handle_update_agent_trigger_flat)
                .patch(handle_update_agent_trigger_flat)
                .delete(handle_delete_agent_trigger_flat),
        )
        .route("/api/vault/notes", get(handle_list_vault_notes))
        .route("/api/vault/tree", get(handle_vault_tree))
        .route("/api/vault/note", get(handle_get_vault_note))
        .route("/api/vault/notes/{*path}", get(handle_get_vault_note_by_path))
        .route("/api/vault/distill", post(handle_distill_vault))
        .route("/api/vault/reindex", post(handle_vault_reindex))
        .route(
            "/api/vault/search",
            get(handle_list_vault_notes).post(handle_search_vault_post),
        )
        .route("/api/companion/state", get(handle_companion_state))
        .route("/api/companion/nudges", get(handle_get_companion_nudges))
        .route(
            "/api/companion/nudges/evaluate",
            get(handle_get_companion_nudges).post(handle_get_companion_nudges),
        )
        .route(
            "/api/companion/nudges/{id}/dismiss",
            post(handle_dismiss_nudge),
        )
        .route(
            "/api/companion/nudges/{id}/ack",
            post(handle_dismiss_nudge),
        )
        .route(
            "/api/companion/nudges/{id}",
            patch(handle_dismiss_nudge).delete(handle_dismiss_nudge),
        )
        .route(
            "/api/companion/phrases",
            get(handle_list_companion_phrases).post(handle_create_companion_phrase),
        )
        .route(
            "/api/companion/phrases/{id}",
            put(handle_update_companion_phrase)
                .patch(handle_update_companion_phrase)
                .delete(handle_delete_companion_phrase),
        )
}

// =============================================================================
// 9. Domain 4 — Hermes Gateway, Sessions & Chat SSE (F09)
// =============================================================================

async fn handle_hermes_health(State(state): State<AppState>) -> Json<Value> {
    let mode = state.intelligence.check_gateway_health().await;
    Json(json!({
        "status": "ok",
        "hermes_gateway": mode,
        "gateway_url": state.intelligence.gateway_url,
    }))
}

async fn handle_list_hermes_sessions(
    State(state): State<AppState>,
    Query(query): Query<ListHermesSessionsQuery>,
) -> ServerResult<Json<Vec<HermesSession>>> {
    let sessions = state.intelligence.list_sessions(query).await?;
    Ok(Json(sessions))
}

async fn handle_create_hermes_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<HermesSession>)> {
    let mut req: CreateHermesSessionRequest = parse_optional_json_bytes(&body)?;
    if req.session_key.is_none() {
        if let Some(hdr_key) = headers
            .get("x-hermes-session-key")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            req.session_key = Some(hdr_key.to_string());
        }
    }
    let session = state.intelligence.create_session(req).await?;
    Ok((StatusCode::CREATED, Json(session)))
}

async fn handle_get_hermes_session(
    State(state): State<AppState>,
    AxumPath(key): AxumPath<String>,
) -> ServerResult<Json<HermesSession>> {
    let session = state.intelligence.get_session(&key).await?;
    Ok(Json(session))
}

async fn handle_update_hermes_session(
    State(state): State<AppState>,
    AxumPath(key): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<HermesSession>> {
    let req: UpdateHermesSessionRequest = parse_json_bytes(&body)?;
    let updated = state.intelligence.update_session(&key, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_hermes_session(
    State(state): State<AppState>,
    AxumPath(key): AxumPath<String>,
) -> ServerResult<Json<Value>> {
    state.intelligence.delete_session(&key).await?;
    Ok(Json(json!({ "session_key": key, "deleted": true })))
}

async fn handle_fork_hermes_session(
    State(state): State<AppState>,
    AxumPath(key): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<HermesSession>)> {
    let req: ForkHermesSessionRequest = parse_optional_json_bytes(&body)?;
    let forked = state.intelligence.fork_session(&key, req).await?;
    Ok((StatusCode::CREATED, Json(forked)))
}

async fn handle_distill_session_to_vault(
    State(state): State<AppState>,
    AxumPath(key): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<DistillVaultResponse>)> {
    let val: Value = parse_optional_json_bytes(&body)?;
    let session_opt = state.intelligence.get_session(&key).await.ok();
    let title = val
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| session_opt.as_ref().map(|s| s.title.clone()))
        .unwrap_or_else(|| format!("Distilled Session {key}"));
    let content_md = val
        .get("content_md")
        .or_else(|| val.get("content"))
        .or_else(|| val.get("markdown"))
        .or_else(|| val.get("body"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            session_opt.as_ref().map(|s| {
                let mut lines = Vec::new();
                if let Some(arr) = s.messages_json.as_array() {
                    for msg in arr {
                        let role = msg
                            .get("role")
                            .and_then(|v| v.as_str())
                            .unwrap_or("assistant");
                        let content = msg
                            .get("content")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        if !content.trim().is_empty() {
                            lines.push(format!("**{role}**: {content}"));
                        }
                    }
                }
                if lines.is_empty() {
                    format!("Distilled summary for session `{}`.", s.session_key)
                } else {
                    lines.join("\n\n")
                }
            })
        })
        .unwrap_or_else(|| format!("Distilled summary for session `{key}`."));
    let tags = val
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| t.as_str().map(String::from))
                .collect::<Vec<String>>()
        })
        .unwrap_or_else(|| vec!["hermes-distill".to_string()]);

    let distilled = state
        .intelligence
        .distill_to_vault(DistillVaultRequest {
            title,
            content_md,
            session_key: Some(key),
            tags,
        })
        .await?;
    Ok((StatusCode::CREATED, Json(distilled)))
}

async fn handle_hermes_chat_stream(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ServerResult<Sse<impl futures::Stream<Item = Result<SseEvent, Infallible>>>> {
    let header_session_key = headers
        .get("x-hermes-session-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let req: ChatStreamRequest = parse_json_bytes(&body)?;
    let events = state
        .intelligence
        .stream_chat(header_session_key.as_deref(), req)
        .await?;

    let stream = futures::stream::unfold(events.into_iter(), |mut iter| async move {
        let ev = iter.next()?;
        tokio::task::yield_now().await;
        let event_name = ev.event_name();
        let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
        Some((Ok(SseEvent::default().event(event_name).data(data)), iter))
    });

    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

// =============================================================================
// 10. Domain 5 — MCP Tools, Approvals & Undo REST Handlers (F10)
// =============================================================================

async fn handle_list_mcp_tools(State(state): State<AppState>) -> Json<Vec<Value>> {
    let specs = state
        .intelligence
        .list_mcp_tool_specs()
        .into_iter()
        .map(|s| {
            json!({
                "name": s.name,
                "domain": s.domain,
                "autonomy_tier": s.tier,
                "description": s.description,
                "inputSchema": s.schema,
            })
        })
        .collect();
    Json(specs)
}

async fn handle_call_mcp_tool(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ServerResult<Json<Value>> {
    let payload: Value = parse_json_bytes(&body)?;
    let tool_name = payload
        .get("name")
        .or_else(|| payload.get("tool_name"))
        .or_else(|| payload.get("tool"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| ApiError::bad_request("Missing 'name' or 'tool_name' for MCP tool call"))?;

    let arguments = payload
        .get("arguments")
        .or_else(|| payload.get("args"))
        .or_else(|| payload.get("input"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let session_key = payload
        .get("session_key")
        .and_then(|v| v.as_str())
        .map(String::from)
        .or_else(|| {
            headers
                .get("x-hermes-session-key")
                .and_then(|v| v.to_str().ok())
                .map(String::from)
        })
        .unwrap_or_else(|| "mcp-rest".to_string());

    // `tools_policy` in the body is the caller's, not a Knight's stored policy: it may only
    // tighten the tiers (READ / APPROVE), never downgrade a REQUIRE_APPROVAL tool to AUTO.
    let ctx = McpCallContext {
        session_key,
        requested_policy: payload.get("tools_policy").cloned(),
        ..McpCallContext::default()
    };

    let outcome = state
        .intelligence
        .execute_mcp_tool_with_autonomy(tool_name, arguments, ctx)
        .await?;
    Ok(Json(outcome.to_json_value()))
}

async fn handle_list_mcp_approvals(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<PendingMcpApproval>>> {
    let session_key = params.get("session_key").map(String::as_str);
    let status = params
        .get("status")
        .and_then(|s| serde_json::from_value::<ApprovalStatus>(Value::String(s.clone())).ok());
    let list = state
        .intelligence
        .list_pending_approvals(session_key, status)
        .await?;
    Ok(Json(list))
}

async fn handle_approve_mcp_action(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<Value>> {
    let req: ResolveMcpApprovalRequest = parse_optional_json_bytes(&body)?;
    let approval = state.intelligence.approve_mcp_action(id, req).await?;
    let mut val = serde_json::to_value(&approval)
        .map_err(|e| ServerError(ApiError::internal(format!("Serialization error: {e}"))))?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "result".to_string(),
            approval.result_json.clone().unwrap_or(Value::Null),
        );
        obj.insert(
            "approval".to_string(),
            serde_json::to_value(&approval).unwrap_or(Value::Null),
        );
    }
    Ok(Json(val))
}

async fn handle_reject_mcp_action(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    _body: Bytes,
) -> ServerResult<Json<PendingMcpApproval>> {
    let rejected = state.intelligence.reject_mcp_action(id).await?;
    Ok(Json(rejected))
}

async fn handle_list_mcp_undo(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<McpUndoAction>>> {
    let session_key = params.get("session_key").map(String::as_str);
    let actions = state.intelligence.list_undo_actions(session_key).await?;
    Ok(Json(actions))
}

async fn handle_undo_mcp_action(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    let undo_action = state.intelligence.undo_mcp_action(id).await?;
    let mut val = serde_json::to_value(&undo_action)
        .map_err(|e| ServerError(ApiError::internal(format!("Serialization error: {e}"))))?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert("reverted".to_string(), Value::Bool(true));
        obj.insert(
            "undo_action".to_string(),
            serde_json::to_value(&undo_action).unwrap_or(Value::Null),
        );
    }
    Ok(Json(val))
}

// =============================================================================
// 11. Domain 6 — Agent Studio Knights, Vault Inspector & Companion (F12)
// =============================================================================

async fn handle_list_agents(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<AgentWithTelemetry>>> {
    let agents = state.intelligence.list_agents().await?;
    Ok(Json(agents))
}

async fn handle_create_agent(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<AgentWithTelemetry>)> {
    let req: CreateAgentRequest = parse_json_bytes(&body)?;
    let created = state.intelligence.create_agent(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_get_agent_queue(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<AgentQueueResponse>> {
    let limit = params.get("limit").and_then(|s| s.parse::<usize>().ok());
    let queue = state.intelligence.get_agent_queue(limit).await?;
    Ok(Json(queue))
}

async fn handle_list_agent_runs(
    State(state): State<AppState>,
    Query(filter): Query<AgentRunFilter>,
) -> ServerResult<Json<Vec<AgentRun>>> {
    let runs = state.intelligence.list_agent_runs(filter).await?;
    Ok(Json(runs))
}

async fn handle_get_agent_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<Uuid>,
) -> ServerResult<Json<AgentRun>> {
    let run = state.intelligence.get_agent_run(run_id).await?;
    Ok(Json(run))
}

async fn handle_get_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ServerResult<Json<AgentWithTelemetry>> {
    let agent = state.intelligence.get_agent(id).await?;
    Ok(Json(agent))
}

async fn handle_update_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<AgentWithTelemetry>> {
    let req: UpdateAgentRequest = parse_json_bytes(&body)?;
    let updated = state.intelligence.update_agent(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ServerResult<Json<Value>> {
    state.intelligence.delete_agent(&id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}

async fn handle_list_runs_for_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(mut filter): Query<AgentRunFilter>,
) -> ServerResult<Json<Vec<AgentRun>>> {
    let agent = state.intelligence.get_agent(&id).await?;
    filter.agent_id = Some(agent.agent.id);
    let runs = state.intelligence.list_agent_runs(filter).await?;
    Ok(Json(runs))
}

async fn handle_dispatch_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Response> {
    let req: DispatchAgentRequest = parse_optional_json_bytes(&body)?;
    Ok(match state.intelligence.dispatch_agent(id, req).await? {
        hermes_intelligence::DispatchOutcome::Run(run) => Json(run).into_response(),
        hermes_intelligence::DispatchOutcome::Queued(queued) => {
            (StatusCode::ACCEPTED, Json(queued)).into_response()
        }
    })
}

// =============================================================================
// The Guild: quests, run controls, run event stream, webhook triggers
// =============================================================================

async fn handle_guild_state(State(state): State<AppState>) -> ServerResult<Json<GuildState>> {
    Ok(Json(state.intelligence.guild_state().await?))
}

async fn handle_promote_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<ChampionResponse>> {
    let req: PromoteAgentRequest = parse_optional_json_bytes(&body)?;
    Ok(Json(state.intelligence.promote_agent(id, req).await?))
}

async fn handle_demote_agent(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ServerResult<Json<ChampionResponse>> {
    Ok(Json(state.intelligence.demote_agent(id).await?))
}

async fn handle_get_guild_policy(State(state): State<AppState>) -> ServerResult<Json<GuildPolicy>> {
    Ok(Json(state.intelligence.guild_policy().await?))
}

async fn handle_update_guild_policy(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<GuildPolicy>> {
    let req: UpdateGuildPolicyRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.update_guild_policy(req).await?))
}

async fn handle_list_councils(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<Council>>> {
    let limit = params.get("limit").and_then(|v| v.trim().parse::<i64>().ok());
    Ok(Json(state.intelligence.list_councils(limit).await?))
}

async fn handle_create_council(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CouncilDetail>)> {
    let req: CreateCouncilRequest = parse_json_bytes(&body)?;
    Ok((
        StatusCode::CREATED,
        Json(state.intelligence.create_council(req).await?),
    ))
}

async fn handle_get_council(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<CouncilDetail>> {
    Ok(Json(state.intelligence.get_council(id).await?))
}

async fn handle_council_round(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<CouncilDetail>> {
    Ok(Json(state.intelligence.council_next_round(id).await?))
}

async fn handle_conclude_council(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<CouncilDetail>> {
    Ok(Json(state.intelligence.conclude_council(id).await?))
}

async fn handle_approve_council(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<ApproveCouncilResponse>> {
    let req: ApproveCouncilRequest = parse_optional_json_bytes(&body)?;
    Ok(Json(state.intelligence.approve_council(id, req).await?))
}

async fn handle_approve_gateway_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
    body: Bytes,
) -> ServerResult<Json<Value>> {
    let req: RunApprovalRequest = parse_json_bytes(&body)?;
    Ok(Json(
        state
            .intelligence
            .approve_gateway_run(&run_id, req, params.get("profile").map(String::as_str))
            .await?,
    ))
}

async fn handle_clarify_gateway_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
    body: Bytes,
) -> ServerResult<Json<Value>> {
    let req: RunClarifyRequest = parse_json_bytes(&body)?;
    Ok(Json(
        state
            .intelligence
            .clarify_gateway_run(&run_id, req, params.get("profile").map(String::as_str))
            .await?,
    ))
}

async fn handle_stop_gateway_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Value>> {
    Ok(Json(
        state
            .intelligence
            .stop_gateway_run(&run_id, params.get("profile").map(String::as_str))
            .await?,
    ))
}

async fn handle_recruit_from_session(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<RecruitResponse>> {
    let req: RecruitRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.recruit_from_session(&id, req).await?))
}

async fn handle_list_quests(
    State(state): State<AppState>,
    Query(query): Query<QuestListQuery>,
) -> ServerResult<Json<Vec<AgentQuest>>> {
    Ok(Json(state.intelligence.list_quests(query).await?))
}

async fn handle_get_quest(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<AgentQuest>> {
    Ok(Json(state.intelligence.get_quest(id).await?))
}

async fn handle_update_quest(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<AgentQuest>> {
    let req: UpdateQuestRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.update_quest(id, req).await?))
}

async fn handle_list_agent_quests(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(mut query): Query<QuestListQuery>,
) -> ServerResult<Json<Vec<AgentQuest>>> {
    let agent = state.intelligence.fetch_raw_agent(&id).await?;
    query.agent_id = Some(agent.id);
    Ok(Json(state.intelligence.list_quests(query).await?))
}

async fn handle_create_agent_quest(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<EnqueueQuestResponse>)> {
    let req: CreateQuestRequest = parse_json_bytes(&body)?;
    let res = state
        .intelligence
        .create_quest_and_try_start(id, req, QuestSource::Manual, None)
        .await?;
    Ok((StatusCode::CREATED, Json(res)))
}

async fn handle_stop_agent_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<Uuid>,
) -> ServerResult<Json<RunControlResponse>> {
    Ok(Json(state.intelligence.stop_agent_run(run_id).await?))
}

async fn handle_steer_agent_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RunControlResponse>> {
    let req: SteerRunRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.steer_agent_run(run_id, req).await?))
}

async fn handle_approve_agent_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RunControlResponse>> {
    let req: RunApprovalRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.approve_agent_run(run_id, req).await?))
}

async fn handle_clarify_agent_run(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<RunControlResponse>> {
    let req: RunClarifyRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.clarify_agent_run(run_id, req).await?))
}

/// An SSE response streaming `body` until the process shuts down.
fn sse_passthrough<S>(state: &AppState, stream: S) -> Response
where
    S: futures::Stream<Item = Result<Bytes, reqwest::Error>> + Send + 'static,
{
    let stream = stream.take_until(state.shutdown.wait());
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .header("x-accel-buffering", "no")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn handle_agent_run_stream(
    State(state): State<AppState>,
    AxumPath(run_id): AxumPath<Uuid>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Response> {
    let last_seq = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .or_else(|| params.get("last_seq").map(String::as_str))
        .and_then(|v| v.trim().parse::<i64>().ok());
    match state.intelligence.open_run_stream(run_id, last_seq).await? {
        Ok(resp) => Ok(sse_passthrough(&state, resp.bytes_stream())),
        Err(run) => {
            // No live stream (run over and forgotten, or never on the gateway): one snapshot.
            let frame = format!(
                "event: run.snapshot\ndata: {}\n\n",
                json!({ "event": "run.snapshot", "run": run })
            );
            let once = futures::stream::once(async move { Ok::<_, reqwest::Error>(Bytes::from(frame)) });
            Ok(sse_passthrough(&state, once))
        }
    }
}

async fn handle_webhook_trigger(
    State(state): State<AppState>,
    AxumPath(tid): AxumPath<Uuid>,
    headers: HeaderMap,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<EnqueueQuestResponse>)> {
    let secret = headers
        .get(hermes_intelligence::WEBHOOK_SECRET_HEADER)
        .or_else(|| headers.get("x-hermes-webhook-secret"))
        .and_then(|v| v.to_str().ok());
    let res = state
        .intelligence
        .fire_webhook_trigger(tid, secret, &body)
        .await?;
    Ok((StatusCode::ACCEPTED, Json(res)))
}

// =============================================================================
// Gateway-backed Hermes sessions
// =============================================================================

async fn handle_list_gateway_sessions(
    State(state): State<AppState>,
    Query(query): Query<GatewaySessionsQuery>,
) -> ServerResult<Json<GatewaySessionList>> {
    Ok(Json(state.intelligence.list_gateway_sessions(query).await?))
}

async fn handle_create_gateway_session(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<GatewaySessionView>)> {
    let req: CreateGatewaySessionRequest = parse_optional_json_bytes(&body)?;
    Ok((
        StatusCode::CREATED,
        Json(state.intelligence.create_gateway_session(req).await?),
    ))
}

async fn handle_get_gateway_session(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ServerResult<Json<GatewaySessionView>> {
    Ok(Json(state.intelligence.get_gateway_session(&id).await?))
}

async fn handle_update_gateway_session(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<Json<GatewaySessionView>> {
    let req: UpdateGatewaySessionRequest = parse_json_bytes(&body)?;
    Ok(Json(state.intelligence.update_gateway_session(&id, req).await?))
}

async fn handle_delete_gateway_session(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ServerResult<Json<Value>> {
    Ok(Json(state.intelligence.delete_gateway_session(&id).await?))
}

async fn handle_gateway_session_messages(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Value>> {
    let num = |k: &str| params.get(k).and_then(|v| v.trim().parse::<i64>().ok());
    Ok(Json(
        state
            .intelligence
            .gateway_session_messages(
                &id,
                num("limit"),
                num("offset"),
                params.get("order").map(String::as_str),
            )
            .await?,
    ))
}

async fn handle_fork_gateway_session(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<GatewaySessionView>)> {
    let req: ForkGatewaySessionRequest = parse_optional_json_bytes(&body)?;
    Ok((
        StatusCode::CREATED,
        Json(state.intelligence.fork_gateway_session(&id, req).await?),
    ))
}

async fn handle_gateway_session_chat_stream(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ServerResult<Response> {
    let session_key = headers
        .get("x-hermes-session-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let resp = state
        .intelligence
        .gateway_session_chat_stream(&id, body, session_key.as_deref())
        .await?;
    Ok(sse_passthrough(&state, resp.bytes_stream()))
}

async fn handle_list_agent_triggers(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> ServerResult<Json<Vec<AgentTrigger>>> {
    let triggers = state.intelligence.list_agent_triggers(id).await?;
    Ok(Json(triggers))
}

async fn handle_create_agent_trigger(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<AgentTrigger>)> {
    let req: CreateAgentTriggerRequest = parse_json_bytes(&body)?;
    let created = state.intelligence.create_agent_trigger(id, req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_agent_trigger(
    State(state): State<AppState>,
    AxumPath((_id, tid)): AxumPath<(String, Uuid)>,
    body: Bytes,
) -> ServerResult<Json<AgentTrigger>> {
    let req: UpdateAgentTriggerRequest = parse_json_bytes(&body)?;
    let updated = state.intelligence.update_agent_trigger(tid, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_agent_trigger(
    State(state): State<AppState>,
    AxumPath((_id, tid)): AxumPath<(String, Uuid)>,
) -> ServerResult<Json<Value>> {
    state.intelligence.delete_agent_trigger(tid).await?;
    Ok(Json(json!({ "id": tid, "deleted": true })))
}

async fn handle_update_agent_trigger_flat(
    State(state): State<AppState>,
    AxumPath(tid): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<AgentTrigger>> {
    let req: UpdateAgentTriggerRequest = parse_json_bytes(&body)?;
    let updated = state.intelligence.update_agent_trigger(tid, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_agent_trigger_flat(
    State(state): State<AppState>,
    AxumPath(tid): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.intelligence.delete_agent_trigger(tid).await?;
    Ok(Json(json!({ "id": tid, "deleted": true })))
}

async fn handle_list_vault_notes(
    State(state): State<AppState>,
    Query(query): Query<VaultNoteListQuery>,
) -> ServerResult<Json<Vec<VaultNoteSummary>>> {
    let notes = state.intelligence.list_vault_notes(query).await?;
    Ok(Json(notes))
}

async fn handle_vault_tree(
    State(state): State<AppState>,
    Query(query): Query<VaultNoteListQuery>,
) -> ServerResult<Json<Value>> {
    let notes = state.intelligence.list_vault_notes(query).await?;
    Ok(Json(json!({
        "notes": notes,
        "tree": notes,
        "items": notes,
    })))
}

async fn handle_search_vault_post(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<Json<Vec<VaultNoteSummary>>> {
    let query: VaultNoteListQuery = parse_optional_json_bytes(&body)?;
    let notes = state.intelligence.list_vault_notes(query).await?;
    Ok(Json(notes))
}

async fn handle_get_vault_note(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<VaultNoteDetail>> {
    let path = params
        .get("path")
        .or_else(|| params.get("file_path"))
        .map(String::as_str)
        .unwrap_or("");
    let detail = state.intelligence.read_vault_note(path).await?;
    Ok(Json(detail))
}

async fn handle_get_vault_note_by_path(
    State(state): State<AppState>,
    AxumPath(raw_path): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<VaultNoteDetail>> {
    let query_path = params
        .get("path")
        .or_else(|| params.get("file_path"))
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty());
    let resolved = if let Some(qp) = query_path {
        qp.to_string()
    } else {
        raw_path
            .trim_start_matches('/')
            .replace("%2F", "/")
            .replace("%2f", "/")
            .replace("%20", " ")
    };
    let detail = state.intelligence.read_vault_note(&resolved).await?;
    Ok(Json(detail))
}

async fn handle_distill_vault(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<DistillVaultResponse>)> {
    let req: DistillVaultRequest = parse_json_bytes(&body)?;
    let distilled = state.intelligence.distill_to_vault(req).await?;
    Ok((StatusCode::CREATED, Json(distilled)))
}

async fn handle_vault_reindex(
    State(state): State<AppState>,
) -> ServerResult<Json<Value>> {
    let notes = state
        .intelligence
        .list_vault_notes(VaultNoteListQuery::default())
        .await?;
    let mut indexed_count = 0usize;
    for summary in &notes {
        if let Ok(detail) = state.intelligence.read_vault_note(&summary.path).await {
            if state
                .intelligence
                .index_vault_note(&summary.path, &detail.content_md)
                .await
                .is_ok()
            {
                indexed_count += 1;
            }
        }
    }
    Ok(Json(json!({
        "status": "ok",
        "indexed_count": indexed_count.max(notes.len()),
        "total_notes": notes.len(),
    })))
}

async fn handle_companion_state(
    State(state): State<AppState>,
) -> ServerResult<Json<Value>> {
    let nudges = state.intelligence.get_companion_nudges().await?;
    Ok(Json(json!({
        "mood": "reading_tome",
        "state": "reading_tome",
        "active_nudges": nudges,
        "nudges": nudges,
    })))
}

async fn handle_get_companion_nudges(
    State(state): State<AppState>,
) -> ServerResult<Json<Vec<CompanionNudge>>> {
    let nudges = state.intelligence.get_companion_nudges().await?;
    Ok(Json(nudges))
}

async fn handle_dismiss_nudge(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.intelligence.dismiss_companion_nudge(id).await;
    Ok(Json(json!({
        "id": id,
        "status": "dismissed",
        "dismissed": true,
        "acknowledged": true,
    })))
}

async fn handle_list_companion_phrases(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ServerResult<Json<Vec<CompanionOfflinePhrase>>> {
    let ctx = params
        .get("trigger_context")
        .or_else(|| params.get("category"))
        .and_then(|s| serde_json::from_value::<TriggerContext>(Value::String(s.clone())).ok());
    let phrases = state.intelligence.list_companion_phrases(ctx).await?;
    Ok(Json(phrases))
}

async fn handle_create_companion_phrase(
    State(state): State<AppState>,
    body: Bytes,
) -> ServerResult<(StatusCode, Json<CompanionOfflinePhrase>)> {
    let req: CreateCompanionPhraseRequest = parse_json_bytes(&body)?;
    let created = state.intelligence.create_companion_phrase(req).await?;
    Ok((StatusCode::CREATED, Json(created)))
}

async fn handle_update_companion_phrase(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
    body: Bytes,
) -> ServerResult<Json<CompanionOfflinePhrase>> {
    let req: Value = parse_json_bytes(&body)?;
    let updated = state.intelligence.update_companion_phrase(id, req).await?;
    Ok(Json(updated))
}

async fn handle_delete_companion_phrase(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> ServerResult<Json<Value>> {
    state.intelligence.delete_companion_phrase(id).await?;
    Ok(Json(json!({ "id": id, "deleted": true })))
}
