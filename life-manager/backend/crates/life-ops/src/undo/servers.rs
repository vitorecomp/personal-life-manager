//! Undo of the servers domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    error::ApiError,
    servers::{ServerNode, UpdateServerRequest},
};
use serde_json::Value;

use crate::{LifeOpsService, mcp_tools::parse_uuid_arg};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &["restore_server_snapshot", "restore_deleted_server"];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "restore_server_snapshot" => {
            let server_id = parse_uuid_arg(payload, &["server_id"])?;
            if let Some(prev_val) = payload.get("previous").filter(|v| !v.is_null()) {
                let prev: ServerNode = serde_json::from_value(prev_val.clone())?;
                svc.update_server(
                    server_id,
                    UpdateServerRequest {
                        name: Some(prev.name),
                        host: Some(prev.host),
                        port: Some(prev.port),
                        check_type: Some(prev.check_type),
                        http_url: prev.http_url,
                        tags: Some(prev.tags),
                    },
                )
                .await?;
            } else {
                svc.delete_server(server_id).await?;
            }
        }
        "restore_deleted_server" => {
            let prev: ServerNode = serde_json::from_value(payload.clone())?;
            sqlx::query(
                    "INSERT INTO server_nodes (id, name, host, port, check_type, http_url, status, last_latency_ms, last_message, latency_history_ms, last_checked_at, tags, created_at, updated_at) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW()) \
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(prev.id)
                .bind(&prev.name)
                .bind(&prev.host)
                .bind(prev.port)
                .bind(prev.check_type)
                .bind(&prev.http_url)
                .bind(prev.status)
                .bind(prev.last_latency_ms)
                .bind(&prev.last_message)
                .bind(&prev.latency_history_ms)
                .bind(prev.last_checked_at)
                .bind(&prev.tags)
                .bind(prev.created_at)
                .execute(&svc.pool)
                .await?;
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    Ok(())
}
