//! Undo of the dashboards domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    dashboards::{
        DashboardWidget, DashboardWithWidgets, ReorderDashboardsRequest, UpdateDashboardRequest,
        UpdateWidgetRequest,
    },
    error::ApiError,
};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    LifeOpsService,
    mcp_tools::{parse_opt_uuid_arg, parse_uuid_arg},
};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &[
    "delete_created_dashboard",
    "restore_dashboard_order",
    "delete_created_widget",
    "restore_widget_snapshot",
    "restore_dashboard_snapshot",
    "restore_deleted_dashboard",
];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "delete_created_dashboard" => {
            let id = parse_uuid_arg(payload, &["dashboard_id"])?;
            svc.delete_dashboard(id).await?;
        }
        "restore_dashboard_order" => {
            let prev_ids: Vec<Uuid> = payload
                .get("previous_order")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            if !prev_ids.is_empty() {
                svc.reorder_dashboards(ReorderDashboardsRequest {
                    dashboard_ids: prev_ids,
                })
                .await?;
            }
            if let (Some(target_id), Some(prev_rot)) = (
                parse_opt_uuid_arg(payload, &["target_id"])?,
                payload
                    .get("previous_in_rotation")
                    .and_then(|v| v.as_bool()),
            ) {
                svc.update_dashboard(
                    target_id,
                    UpdateDashboardRequest {
                        in_rotation: Some(prev_rot),
                        ..Default::default()
                    },
                )
                .await?;
            }
        }
        "delete_created_widget" => {
            let dashboard_id = parse_uuid_arg(payload, &["dashboard_id"])?;
            let widget_id = parse_uuid_arg(payload, &["widget_id"])?;
            svc.delete_widget(dashboard_id, widget_id).await?;
        }
        "restore_widget_snapshot" => {
            let prev: DashboardWidget = serde_json::from_value(payload.clone())?;
            svc.update_widget(
                prev.dashboard_id,
                prev.id,
                UpdateWidgetRequest {
                    title: Some(prev.title),
                    source_kind: Some(prev.source_kind),
                    renderer_kind: Some(prev.renderer_kind),
                    grid_rect: Some(prev.grid_rect),
                    source_config: Some(prev.source_config),
                    refresh_interval_seconds: Some(prev.refresh_interval_seconds),
                    sort_order: Some(prev.sort_order),
                },
            )
            .await?;
        }
        "restore_dashboard_snapshot" => {
            let snap: DashboardWithWidgets = serde_json::from_value(payload.clone())?;
            svc.update_dashboard(
                snap.dashboard.id,
                UpdateDashboardRequest {
                    slug: Some(snap.dashboard.slug),
                    title: Some(snap.dashboard.title),
                    cycle_seconds: Some(snap.dashboard.cycle_seconds),
                    in_rotation: Some(snap.dashboard.in_rotation),
                    sort_order: Some(snap.dashboard.sort_order),
                    layout_cols: Some(snap.dashboard.layout_cols),
                    layout_rows: Some(snap.dashboard.layout_rows),
                },
            )
            .await?;
            for w in snap.widgets {
                let _ = svc
                    .update_widget(
                        snap.dashboard.id,
                        w.id,
                        UpdateWidgetRequest {
                            title: Some(w.title),
                            source_kind: Some(w.source_kind),
                            renderer_kind: Some(w.renderer_kind),
                            grid_rect: Some(w.grid_rect),
                            source_config: Some(w.source_config),
                            refresh_interval_seconds: Some(w.refresh_interval_seconds),
                            sort_order: Some(w.sort_order),
                        },
                    )
                    .await;
            }
        }
        "restore_deleted_dashboard" => {
            let snap: DashboardWithWidgets = serde_json::from_value(payload.clone())?;
            let d = snap.dashboard;
            sqlx::query(
                    "INSERT INTO dashboards (id, slug, title, cycle_seconds, in_rotation, sort_order, layout_cols, layout_rows, created_at, updated_at) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW()) \
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(d.id)
                .bind(&d.slug)
                .bind(&d.title)
                .bind(d.cycle_seconds)
                .bind(d.in_rotation)
                .bind(d.sort_order)
                .bind(d.layout_cols)
                .bind(d.layout_rows)
                .bind(d.created_at)
                .execute(&svc.pool)
                .await?;

            for w in snap.widgets {
                sqlx::query(
                        "INSERT INTO dashboard_widgets (id, dashboard_id, title, source_kind, renderer_kind, grid_rect, source_config, refresh_interval_seconds, cached_payload, last_refreshed_at, sort_order, created_at, updated_at) \
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW()) \
                         ON CONFLICT (id) DO NOTHING",
                    )
                    .bind(w.id)
                    .bind(w.dashboard_id)
                    .bind(&w.title)
                    .bind(w.source_kind)
                    .bind(w.renderer_kind)
                    .bind(serde_json::to_value(w.grid_rect)?)
                    .bind(&w.source_config)
                    .bind(w.refresh_interval_seconds)
                    .bind(&w.cached_payload)
                    .bind(w.last_refreshed_at)
                    .bind(w.sort_order)
                    .bind(w.created_at)
                    .execute(&svc.pool)
                    .await?;
            }
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    Ok(())
}
