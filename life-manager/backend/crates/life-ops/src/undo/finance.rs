//! Undo of the finance domain's MCP mutations (run by its owner: `/internal/undo` or in-process).

use hermes_domain::{
    error::ApiError,
    finance::{PortfolioAsset, RetirementConfig, UpdateRetirementConfigRequest},
    internal::{GoalInput, InternalEvent},
};
use serde_json::Value;

use crate::{
    LifeOpsService,
    mcp_tools::{parse_str_arg, parse_uuid_arg},
};

/// The undo kinds this domain applies.
pub const KINDS: &[&str] = &[
    "restore_asset_snapshot",
    "restore_deleted_asset",
    "restore_monthly_plan",
    "restore_retirement_config",
];

pub(crate) async fn apply(
    svc: &LifeOpsService,
    kind: &str,
    payload: &Value,
) -> Result<(), ApiError> {
    match kind {
        "restore_asset_snapshot" => {
            let asset_id = parse_uuid_arg(payload, &["asset_id"])?;
            if let Some(prev_val) = payload.get("previous_asset").filter(|v| !v.is_null()) {
                let prev: PortfolioAsset = serde_json::from_value(prev_val.clone())?;
                sqlx::query(
                        "UPDATE portfolio_assets \
                         SET symbol = $2, name = $3, asset_class = $4, currency = $5, in_portfolio = $6, quantity = $7, avg_cost_cents = $8, current_price_cents = $9, previous_close_cents = $10, dividend_yield_pct = $11, target_weight_pct = $12, alert_low_cents = $13, alert_high_cents = $14, thesis_md = $15, updated_at = NOW() \
                         WHERE id = $1",
                    )
                    .bind(prev.id)
                    .bind(&prev.symbol)
                    .bind(&prev.name)
                    .bind(prev.asset_class)
                    .bind(prev.currency)
                    .bind(prev.in_portfolio)
                    .bind(prev.quantity)
                    .bind(prev.avg_cost_cents)
                    .bind(prev.current_price_cents)
                    .bind(prev.previous_close_cents)
                    .bind(prev.dividend_yield_pct)
                    .bind(prev.target_weight_pct)
                    .bind(prev.alert_low_cents)
                    .bind(prev.alert_high_cents)
                    .bind(&prev.thesis_md)
                    .execute(&svc.pool)
                    .await?;
            } else {
                svc.delete_asset(asset_id).await?;
            }
        }
        "restore_deleted_asset" => {
            let prev: PortfolioAsset = serde_json::from_value(payload.clone())?;
            sqlx::query(
                    "INSERT INTO portfolio_assets (id, symbol, name, asset_class, currency, in_portfolio, quantity, avg_cost_cents, current_price_cents, previous_close_cents, dividend_yield_pct, target_weight_pct, alert_low_cents, alert_high_cents, thesis_md, quote_source, last_quote_at, created_at, updated_at) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW()) \
                     ON CONFLICT (id) DO NOTHING",
                )
                .bind(prev.id)
                .bind(&prev.symbol)
                .bind(&prev.name)
                .bind(prev.asset_class)
                .bind(prev.currency)
                .bind(prev.in_portfolio)
                .bind(prev.quantity)
                .bind(prev.avg_cost_cents)
                .bind(prev.current_price_cents)
                .bind(prev.previous_close_cents)
                .bind(prev.dividend_yield_pct)
                .bind(prev.target_weight_pct)
                .bind(prev.alert_low_cents)
                .bind(prev.alert_high_cents)
                .bind(&prev.thesis_md)
                .bind(&prev.quote_source)
                .bind(prev.last_quote_at)
                .bind(prev.created_at)
                .execute(&svc.pool)
                .await?;
        }
        "restore_monthly_plan" => {
            let month = parse_str_arg(payload, &["month"])?;
            if let Some(prev_val) = payload.get("previous").filter(|v| !v.is_null()) {
                let prev: hermes_domain::finance::MonthlyInvestmentPlan =
                    serde_json::from_value(prev_val.clone())?;
                sqlx::query(
                        "UPDATE monthly_investment_plans \
                         SET currency = $2, fx_usd_brl = $3, salary_income_cents = $4, planned_spend_cents = $5, actual_spend_cents = $6, planned_investment_cents = $7, actual_invested_cents = $8, allocations_json = $9, notes_md = $10, updated_at = NOW() \
                         WHERE month = $1",
                    )
                    .bind(month)
                    .bind(prev.currency)
                    .bind(prev.fx_usd_brl)
                    .bind(prev.salary_income_cents)
                    .bind(prev.planned_spend_cents)
                    .bind(prev.actual_spend_cents)
                    .bind(prev.planned_investment_cents)
                    .bind(prev.actual_invested_cents)
                    .bind(&prev.allocations_json)
                    .bind(&prev.notes_md)
                    .execute(&svc.pool)
                    .await?;
            } else {
                sqlx::query("DELETE FROM monthly_investment_plans WHERE month = $1")
                    .bind(month)
                    .execute(&svc.pool)
                    .await?;
            }
        }
        "restore_retirement_config" => {
            let prev: RetirementConfig = serde_json::from_value(payload.clone())?;
            svc.update_retirement_config(UpdateRetirementConfigRequest {
                expected_real_return_pct: Some(prev.expected_real_return_pct),
                safe_withdrawal_rate_pct: Some(prev.safe_withdrawal_rate_pct),
                override_retirement_monthly_spend_cents: prev
                    .override_retirement_monthly_spend_cents,
                macro_class_targets_json: Some(prev.macro_class_targets_json),
                current_age: prev.current_age,
            })
            .await?;
        }
        other => {
            return Err(ApiError::internal(format!(
                "Unsupported undo_kind '{other}'"
            )));
        }
    }

    if matches!(kind, "restore_asset_snapshot" | "restore_deleted_asset") {
        svc.emit_internal(InternalEvent::goal_inputs([GoalInput::Finance]));
    }
    Ok(())
}
