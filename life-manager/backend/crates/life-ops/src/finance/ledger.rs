//! The transactions ledger: manual entries (CRUD) and the holdings derived from them.
//!
//! Rules (Brazilian average cost), replayed in date order (same day: splits/bonuses, then buys and
//! transfers in, then sells and transfers out, then income and fees):
//! - buy: `avg = (q·avg + q_b·p_b + fees) / (q + q_b)`;
//! - sell: `avg` stays, realized P&L `+= (p_s − avg)·q_s − fees` (on the shares actually held);
//! - split: `split_ratio` r multiplies the shares and divides `avg`; without a ratio, `quantity`
//!   shares are added at zero cost (avg lowered proportionally);
//! - bonus: `quantity` shares added at `price_cents` (zero when absent);
//! - transfer in/out: shares move at `price_cents` (in) or at the current average (in without a
//!   price, and out); no realized P&L;
//! - dividend / jcp: income (`total_cents`, else `quantity × price_cents`); fee: a realized loss.
//!
//! An asset with at least one transaction gets `quantity` / `avg_cost_cents` from the ledger after
//! every change, and `in_portfolio = quantity > 0` (a closed position moves to the watchlist, a new
//! buy brings it back). Removing an asset's last transaction leaves it closed (quantity 0) on the
//! watchlist. Assets without transactions keep their manual quantity and cost.

use std::collections::BTreeSet;

use chrono::{NaiveDate, Utc};
use hermes_domain::error::ApiError;
use hermes_domain::events::SystemEvent;
use hermes_domain::finance::CurrencyCode;
use hermes_domain::id::new_uuid_v7;
use hermes_domain::portfolio::{
    CreateTransactionRequest, PortfolioTransaction, TransactionKind, TransactionListQuery,
    UpdateTransactionRequest,
};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::service::LifeOpsService;

// =============================================================================
// Pure ledger math
// =============================================================================

/// One transaction as the ledger math sees it. Money in cents (native currency) as decimals;
/// `fx` converts native cents to base-currency cents at the trade date (1 for the native view).
#[derive(Debug, Clone, PartialEq)]
pub struct LedgerEntry {
    pub kind: TransactionKind,
    pub date: NaiveDate,
    pub quantity: Decimal,
    pub split_ratio: Option<Decimal>,
    pub price: Option<Decimal>,
    pub fees: Decimal,
    pub total: Option<Decimal>,
    pub fx: Decimal,
}

impl LedgerEntry {
    pub fn from_transaction(tx: &PortfolioTransaction, fx: Decimal) -> Self {
        Self {
            kind: tx.kind,
            date: tx.trade_date,
            quantity: tx.quantity,
            split_ratio: tx.split_ratio,
            price: tx.price_cents.map(Decimal::from),
            fees: Decimal::from(tx.fees_cents),
            total: tx.total_cents.map(Decimal::from),
            fx,
        }
    }

    /// Income amount of a dividend / jcp, or the amount of a standalone fee (native cents).
    pub fn amount(&self) -> Decimal {
        match self.total {
            Some(t) => t.abs(),
            None => match self.price {
                Some(p) if self.quantity > Decimal::ZERO => self.quantity * p,
                Some(p) => p,
                None => self.fees,
            },
        }
    }
}

/// Order of kinds within one day.
pub fn same_day_rank(kind: TransactionKind) -> u8 {
    match kind {
        TransactionKind::Split | TransactionKind::Bonus => 0,
        TransactionKind::Buy | TransactionKind::TransferIn => 1,
        TransactionKind::Sell | TransactionKind::TransferOut => 2,
        TransactionKind::Dividend | TransactionKind::Jcp | TransactionKind::Fee => 3,
    }
}

/// Cash moved by one entry (native cents): `flow` = money put in (+) or taken out (−) of the
/// position (buys, sells, transfers at cost), `income` = dividends/jcp (+) and fees (−).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct LedgerFlow {
    pub flow: Decimal,
    pub income: Decimal,
}

/// The state of one asset after replaying its ledger.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct LedgerState {
    pub quantity: Decimal,
    /// Native cents per unit.
    pub avg_cost: Decimal,
    /// Base-currency cents per unit (each lot at its trade-date FX).
    pub avg_cost_base: Decimal,
    pub realized: Decimal,
    pub realized_base: Decimal,
    pub dividends: Decimal,
    pub dividends_base: Decimal,
    /// Net contributions: buys and transfers in at cost, minus sell proceeds and transfers out.
    pub invested: Decimal,
    pub invested_base: Decimal,
    /// Everything ever paid for the position (buys incl. fees, transfers in, priced bonuses).
    pub gross_cost: Decimal,
    pub gross_cost_base: Decimal,
    pub entries: usize,
}

impl LedgerState {
    /// Applies one entry; returns the cash it moved.
    pub fn apply(&mut self, e: &LedgerEntry) -> LedgerFlow {
        self.entries += 1;
        let zero = Decimal::ZERO;
        let q = self.quantity;
        let fx = if e.fx > zero { e.fx } else { Decimal::ONE };
        match e.kind {
            TransactionKind::Buy => {
                let price = e.price.unwrap_or(zero);
                let cost = e.quantity * price + e.fees;
                let new_q = q + e.quantity;
                if new_q > zero {
                    self.avg_cost = (q * self.avg_cost + cost) / new_q;
                    self.avg_cost_base = (q * self.avg_cost_base + cost * fx) / new_q;
                }
                self.quantity = new_q;
                self.invested += cost;
                self.invested_base += cost * fx;
                self.gross_cost += cost;
                self.gross_cost_base += cost * fx;
                LedgerFlow {
                    flow: cost,
                    income: zero,
                }
            }
            TransactionKind::Sell => {
                let price = e.price.unwrap_or(zero);
                let sold = e.quantity.min(q).max(zero);
                self.realized += (price - self.avg_cost) * sold - e.fees;
                self.realized_base += (price * fx - self.avg_cost_base) * sold - e.fees * fx;
                let proceeds = e.quantity * price - e.fees;
                self.quantity = (q - e.quantity).max(zero);
                self.invested -= proceeds;
                self.invested_base -= proceeds * fx;
                LedgerFlow {
                    flow: -proceeds,
                    income: zero,
                }
            }
            TransactionKind::Split => {
                if let Some(ratio) = e.split_ratio.filter(|r| *r > zero) {
                    self.quantity = q * ratio;
                    self.avg_cost /= ratio;
                    self.avg_cost_base /= ratio;
                } else if e.quantity > zero {
                    let new_q = q + e.quantity;
                    self.avg_cost = q * self.avg_cost / new_q;
                    self.avg_cost_base = q * self.avg_cost_base / new_q;
                    self.quantity = new_q;
                }
                LedgerFlow::default()
            }
            TransactionKind::Bonus => {
                let price = e.price.unwrap_or(zero);
                let new_q = q + e.quantity;
                if new_q > zero {
                    self.avg_cost = (q * self.avg_cost + e.quantity * price) / new_q;
                    self.avg_cost_base = (q * self.avg_cost_base + e.quantity * price * fx) / new_q;
                }
                self.quantity = new_q;
                self.gross_cost += e.quantity * price;
                self.gross_cost_base += e.quantity * price * fx;
                LedgerFlow::default()
            }
            TransactionKind::TransferIn => {
                let (unit, unit_base) = match e.price {
                    Some(p) => (p, p * fx),
                    None => (self.avg_cost, self.avg_cost_base),
                };
                let new_q = q + e.quantity;
                if new_q > zero {
                    self.avg_cost = (q * self.avg_cost + e.quantity * unit) / new_q;
                    self.avg_cost_base = (q * self.avg_cost_base + e.quantity * unit_base) / new_q;
                }
                self.quantity = new_q;
                let value = e.quantity * unit;
                self.invested += value;
                self.invested_base += e.quantity * unit_base;
                self.gross_cost += value;
                self.gross_cost_base += e.quantity * unit_base;
                LedgerFlow {
                    flow: value,
                    income: zero,
                }
            }
            TransactionKind::TransferOut => {
                let moved = e.quantity.min(q).max(zero);
                let value = moved * self.avg_cost;
                self.invested -= value;
                self.invested_base -= moved * self.avg_cost_base;
                self.quantity = (q - e.quantity).max(zero);
                LedgerFlow {
                    flow: -value,
                    income: zero,
                }
            }
            TransactionKind::Dividend | TransactionKind::Jcp => {
                let amount = e.amount();
                self.dividends += amount;
                self.dividends_base += amount * fx;
                LedgerFlow {
                    flow: zero,
                    income: amount,
                }
            }
            TransactionKind::Fee => {
                let amount = e.amount();
                self.realized -= amount;
                self.realized_base -= amount * fx;
                LedgerFlow {
                    flow: zero,
                    income: -amount,
                }
            }
        }
    }

    pub fn is_closed(&self) -> bool {
        self.entries > 0 && self.quantity <= Decimal::ZERO
    }
}

/// Sorts entries into replay order (date, then [`same_day_rank`]; stable otherwise).
pub fn sort_entries(entries: &mut [LedgerEntry]) {
    entries.sort_by(|a, b| {
        a.date
            .cmp(&b.date)
            .then(same_day_rank(a.kind).cmp(&same_day_rank(b.kind)))
    });
}

/// Replays `entries` (sorted here) from an empty position.
pub fn replay(entries: &[LedgerEntry]) -> LedgerState {
    let mut sorted = entries.to_vec();
    sort_entries(&mut sorted);
    let mut state = LedgerState::default();
    for e in &sorted {
        state.apply(e);
    }
    state
}

/// Rejects transactions the ledger can't use.
pub fn validate_transaction(
    kind: TransactionKind,
    quantity: Decimal,
    split_ratio: Option<Decimal>,
    price_cents: Option<i64>,
    fees_cents: i64,
    total_cents: Option<i64>,
) -> Result<(), ApiError> {
    if quantity < Decimal::ZERO {
        return Err(ApiError::bad_request("quantity must not be negative"));
    }
    if fees_cents < 0 || price_cents.is_some_and(|p| p < 0) {
        return Err(ApiError::bad_request(
            "price_cents and fees_cents must not be negative",
        ));
    }
    if split_ratio.is_some_and(|r| r <= Decimal::ZERO) {
        return Err(ApiError::bad_request("split_ratio must be greater than 0"));
    }
    match kind {
        TransactionKind::Buy | TransactionKind::Sell => {
            if quantity <= Decimal::ZERO {
                return Err(ApiError::bad_request("quantity must be greater than 0"));
            }
            if price_cents.is_none() {
                return Err(ApiError::bad_request(format!(
                    "price_cents is required for a {}",
                    kind.as_str()
                )));
            }
        }
        TransactionKind::TransferIn | TransactionKind::TransferOut | TransactionKind::Bonus => {
            if quantity <= Decimal::ZERO {
                return Err(ApiError::bad_request("quantity must be greater than 0"));
            }
        }
        TransactionKind::Split => {
            if quantity <= Decimal::ZERO && split_ratio.is_none() {
                return Err(ApiError::bad_request(
                    "a split needs quantity (shares added) > 0 or a split_ratio",
                ));
            }
        }
        TransactionKind::Dividend | TransactionKind::Jcp => {
            let amount_given = total_cents.is_some_and(|t| t > 0)
                || (quantity > Decimal::ZERO && price_cents.is_some_and(|p| p > 0));
            if !amount_given {
                return Err(ApiError::bad_request(
                    "a dividend/jcp needs total_cents > 0 (or quantity and price_cents)",
                ));
            }
        }
        TransactionKind::Fee => {
            if !(total_cents.is_some_and(|t| t > 0)
                || fees_cents > 0
                || price_cents.is_some_and(|p| p > 0))
            {
                return Err(ApiError::bad_request("a fee needs total_cents > 0"));
            }
        }
    }
    Ok(())
}

// =============================================================================
// Database: transactions CRUD and derived holdings
// =============================================================================

const TX_SELECT: &str = "SELECT t.*, a.symbol FROM portfolio_transactions t \
                         JOIN portfolio_assets a ON a.id = t.asset_id";

/// Recomputes `quantity`, `avg_cost_cents` and `in_portfolio` of `asset_ids` from their ledgers.
/// An asset left without transactions is closed (quantity 0, watchlist).
pub async fn recompute_holdings(
    conn: &mut PgConnection,
    asset_ids: &[Uuid],
) -> Result<(), ApiError> {
    let ids: BTreeSet<Uuid> = asset_ids.iter().copied().collect();
    for asset_id in ids {
        let txs = sqlx::query_as::<_, PortfolioTransaction>(&format!(
            "{TX_SELECT} WHERE t.asset_id = $1 ORDER BY t.trade_date, t.created_at, t.id"
        ))
        .bind(asset_id)
        .fetch_all(&mut *conn)
        .await?;
        let entries: Vec<LedgerEntry> = txs
            .iter()
            .map(|tx| LedgerEntry::from_transaction(tx, Decimal::ONE))
            .collect();
        let state = replay(&entries);
        let quantity = state.quantity.max(Decimal::ZERO).round_dp(8);
        let avg_cost_cents = if quantity > Decimal::ZERO {
            state.avg_cost.round().to_i64().unwrap_or(0).max(0)
        } else {
            0
        };
        sqlx::query(
            "UPDATE portfolio_assets SET quantity = $2, avg_cost_cents = $3, in_portfolio = $4, \
             updated_at = NOW() WHERE id = $1",
        )
        .bind(asset_id)
        .bind(quantity)
        .bind(avg_cost_cents)
        .bind(quantity > Decimal::ZERO)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

impl LifeOpsService {
    pub async fn list_transactions(
        &self,
        query: TransactionListQuery,
    ) -> Result<Vec<PortfolioTransaction>, ApiError> {
        let rows = sqlx::query_as::<_, PortfolioTransaction>(&format!(
            "{TX_SELECT} WHERE ($1::uuid IS NULL OR t.asset_id = $1) \
               AND ($2::date IS NULL OR t.trade_date >= $2) \
               AND ($3::date IS NULL OR t.trade_date <= $3) \
             ORDER BY t.trade_date DESC, t.created_at DESC, t.id DESC"
        ))
        .bind(query.asset_id)
        .bind(query.from)
        .bind(query.to)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows)
    }

    pub async fn get_transaction(&self, id: Uuid) -> Result<PortfolioTransaction, ApiError> {
        sqlx::query_as::<_, PortfolioTransaction>(&format!("{TX_SELECT} WHERE t.id = $1"))
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| ApiError::not_found(format!("Transaction {id} not found")))
    }

    pub async fn create_transaction(
        &self,
        req: CreateTransactionRequest,
    ) -> Result<PortfolioTransaction, ApiError> {
        let asset_row: Option<(Uuid, CurrencyCode, String)> = match (
            req.asset_id,
            req.symbol.as_deref(),
        ) {
            (Some(id), _) => {
                sqlx::query_as("SELECT id, currency, symbol FROM portfolio_assets WHERE id = $1")
                    .bind(id)
                    .fetch_optional(&self.pool)
                    .await?
            }
            (None, Some(symbol)) if !symbol.trim().is_empty() => sqlx::query_as(
                "SELECT id, currency, symbol FROM portfolio_assets WHERE UPPER(symbol) = UPPER($1)",
            )
            .bind(symbol.trim())
            .fetch_optional(&self.pool)
            .await?,
            _ => return Err(ApiError::bad_request("asset_id or symbol is required")),
        };
        let Some((asset_id, asset_currency, symbol)) = asset_row else {
            return Err(ApiError::not_found(
                "Unknown asset: create the asset first, then record its transactions",
            ));
        };
        let currency = req.currency.unwrap_or(asset_currency);
        if currency != asset_currency {
            return Err(ApiError::bad_request(format!(
                "currency must match the asset's currency ({symbol} trades in {asset_currency:?})"
            )));
        }
        validate_transaction(
            req.kind,
            req.quantity,
            req.split_ratio,
            req.price_cents,
            req.fees_cents,
            req.total_cents,
        )?;
        let id = new_uuid_v7();
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            r#"
            INSERT INTO portfolio_transactions (
                id, asset_id, kind, trade_date, quantity, split_ratio, price_cents, fees_cents,
                total_cents, currency, broker, source, notes
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'manual', $12)
            "#,
        )
        .bind(id)
        .bind(asset_id)
        .bind(req.kind)
        .bind(req.trade_date)
        .bind(req.quantity.round_dp(8))
        .bind(req.split_ratio)
        .bind(req.price_cents)
        .bind(req.fees_cents)
        .bind(req.total_cents)
        .bind(currency)
        .bind(
            req.broker
                .map(|b| b.trim().to_string())
                .filter(|b| !b.is_empty()),
        )
        .bind(req.notes.trim())
        .execute(&mut *tx)
        .await?;
        recompute_holdings(&mut tx, &[asset_id]).await?;
        tx.commit().await?;
        self.backfill_if_missing(&symbol);
        self.after_ledger_change(&[symbol]);
        self.get_transaction(id).await
    }

    pub async fn update_transaction(
        &self,
        id: Uuid,
        req: UpdateTransactionRequest,
    ) -> Result<PortfolioTransaction, ApiError> {
        let existing = self.get_transaction(id).await?;
        let kind = req.kind.unwrap_or(existing.kind);
        let trade_date = req.trade_date.unwrap_or(existing.trade_date);
        let quantity = req.quantity.unwrap_or(existing.quantity);
        let split_ratio = hermes_domain::nullable::apply(req.split_ratio, existing.split_ratio);
        let price_cents = hermes_domain::nullable::apply(req.price_cents, existing.price_cents);
        let fees_cents = req.fees_cents.unwrap_or(existing.fees_cents);
        let total_cents = hermes_domain::nullable::apply(req.total_cents, existing.total_cents);
        let broker = hermes_domain::nullable::apply(req.broker, existing.broker)
            .map(|b| b.trim().to_string())
            .filter(|b| !b.is_empty());
        let notes = req.notes.unwrap_or(existing.notes);
        validate_transaction(
            kind,
            quantity,
            split_ratio,
            price_cents,
            fees_cents,
            total_cents,
        )?;

        let mut tx = self.pool.begin().await?;
        sqlx::query(
            r#"
            UPDATE portfolio_transactions
            SET kind = $2, trade_date = $3, quantity = $4, split_ratio = $5, price_cents = $6,
                fees_cents = $7, total_cents = $8, broker = $9, notes = $10, updated_at = NOW()
            WHERE id = $1
            "#,
        )
        .bind(id)
        .bind(kind)
        .bind(trade_date)
        .bind(quantity.round_dp(8))
        .bind(split_ratio)
        .bind(price_cents)
        .bind(fees_cents)
        .bind(total_cents)
        .bind(broker)
        .bind(notes.trim())
        .execute(&mut *tx)
        .await?;
        recompute_holdings(&mut tx, &[existing.asset_id]).await?;
        tx.commit().await?;
        self.after_ledger_change(&[existing.symbol]);
        self.get_transaction(id).await
    }

    pub async fn delete_transaction(&self, id: Uuid) -> Result<(), ApiError> {
        let existing = self.get_transaction(id).await?;
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM portfolio_transactions WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        recompute_holdings(&mut tx, &[existing.asset_id]).await?;
        tx.commit().await?;
        self.after_ledger_change(&[existing.symbol]);
        Ok(())
    }

    /// Whether `asset_id` has ledger entries (its holdings are derived).
    pub async fn asset_has_transactions(&self, asset_id: Uuid) -> Result<bool, ApiError> {
        let has: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM portfolio_transactions WHERE asset_id = $1)",
        )
        .bind(asset_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(has)
    }

    /// Re-derives an asset's holdings from its ledger (no-op without transactions).
    pub async fn rederive_holdings_if_ledger(&self, asset_id: Uuid) -> Result<bool, ApiError> {
        if !self.asset_has_transactions(asset_id).await? {
            return Ok(false);
        }
        let mut conn = self.pool.acquire().await?;
        recompute_holdings(&mut conn, &[asset_id]).await?;
        Ok(true)
    }

    /// Tells the web and the goals service that holdings changed.
    pub(crate) fn after_ledger_change(&self, symbols: &[String]) {
        self.emit_event(SystemEvent::PortfolioUpdated {
            reason: "ledger".to_string(),
            symbols: symbols.to_vec(),
            timestamp: Utc::now(),
        });
        self.emit_internal(hermes_domain::internal::InternalEvent::goal_inputs([
            hermes_domain::internal::GoalInput::Finance,
        ]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn d(s: &str) -> Decimal {
        Decimal::from_str(s).unwrap()
    }
    fn day(n: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2024, 1, n).unwrap()
    }
    fn entry(kind: TransactionKind, date: u32, qty: &str, price: Option<i64>) -> LedgerEntry {
        LedgerEntry {
            kind,
            date: day(date),
            quantity: d(qty),
            split_ratio: None,
            price: price.map(Decimal::from),
            fees: Decimal::ZERO,
            total: None,
            fx: Decimal::ONE,
        }
    }

    #[test]
    fn buys_average_cost_including_fees() {
        let mut b2 = entry(TransactionKind::Buy, 3, "100", Some(1200));
        b2.fees = d("1000");
        let state = replay(&[entry(TransactionKind::Buy, 2, "100", Some(1000)), b2]);
        assert_eq!(state.quantity, d("200"));
        // (100·1000 + 100·1200 + 1000) / 200 = 1105
        assert_eq!(state.avg_cost, d("1105"));
        assert_eq!(state.invested, d("221000"));
        assert_eq!(state.gross_cost, d("221000"));
    }

    #[test]
    fn sells_keep_average_and_book_realized_pnl() {
        let mut sell = entry(TransactionKind::Sell, 5, "50", Some(1500));
        sell.fees = d("500");
        let state = replay(&[entry(TransactionKind::Buy, 2, "100", Some(1000)), sell]);
        assert_eq!(state.quantity, d("50"));
        assert_eq!(state.avg_cost, d("1000"));
        // (1500 − 1000)·50 − 500
        assert_eq!(state.realized, d("24500"));
        // 100 000 in, 74 500 out
        assert_eq!(state.invested, d("25500"));
    }

    #[test]
    fn selling_everything_closes_and_a_new_buy_restarts_the_average() {
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "10", Some(1000)),
            entry(TransactionKind::Sell, 3, "10", Some(1100)),
        ]);
        assert_eq!(state.quantity, Decimal::ZERO);
        assert!(state.is_closed());
        assert_eq!(state.realized, d("1000"));
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "10", Some(1000)),
            entry(TransactionKind::Sell, 3, "10", Some(1100)),
            entry(TransactionKind::Buy, 4, "5", Some(2000)),
        ]);
        assert_eq!(state.quantity, d("5"));
        assert_eq!(state.avg_cost, d("2000"));
        assert!(!state.is_closed());
        // Overselling clamps at zero and books P&L only on the shares held.
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "10", Some(1000)),
            entry(TransactionKind::Sell, 3, "15", Some(1100)),
        ]);
        assert_eq!(state.quantity, Decimal::ZERO);
        assert_eq!(state.realized, d("1000"));
    }

    #[test]
    fn splits_and_bonuses_add_shares_and_lower_the_average() {
        // Ratio split 2:1.
        let mut split = entry(TransactionKind::Split, 3, "0", None);
        split.split_ratio = Some(d("2"));
        let state = replay(&[entry(TransactionKind::Buy, 2, "100", Some(1000)), split]);
        assert_eq!(state.quantity, d("200"));
        assert_eq!(state.avg_cost, d("500"));
        // Shares-added split (B3 "Desdobro" rows give the shares received).
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "100", Some(1000)),
            entry(TransactionKind::Split, 3, "100", None),
        ]);
        assert_eq!(state.quantity, d("200"));
        assert_eq!(state.avg_cost, d("500"));
        // Bonus at zero cost, and with a price.
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "100", Some(1000)),
            entry(TransactionKind::Bonus, 3, "10", None),
        ]);
        assert_eq!(state.quantity, d("110"));
        assert_eq!(state.avg_cost.round_dp(4), d("909.0909"));
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "100", Some(1000)),
            entry(TransactionKind::Bonus, 3, "10", Some(500)),
        ]);
        assert_eq!(state.avg_cost.round_dp(4), d("954.5455"));
        // A split on the day of a buy applies first.
        let mut same_day_split = entry(TransactionKind::Split, 2, "0", None);
        same_day_split.split_ratio = Some(d("2"));
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "10", Some(1000)),
            same_day_split,
        ]);
        assert_eq!(state.quantity, d("10"));
        assert_eq!(state.avg_cost, d("1000"));
    }

    #[test]
    fn transfers_move_shares_at_average_cost() {
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "100", Some(1000)),
            entry(TransactionKind::TransferOut, 3, "40", None),
            entry(TransactionKind::TransferIn, 4, "40", None),
        ]);
        assert_eq!(state.quantity, d("100"));
        assert_eq!(state.avg_cost, d("1000"));
        assert_eq!(state.realized, Decimal::ZERO);
        assert_eq!(state.invested, d("100000"));
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "100", Some(1000)),
            entry(TransactionKind::TransferIn, 4, "100", Some(2000)),
        ]);
        assert_eq!(state.avg_cost, d("1500"));
    }

    #[test]
    fn income_fees_and_base_currency_cost() {
        let mut div = entry(TransactionKind::Dividend, 5, "100", None);
        div.total = Some(d("7500"));
        let jcp = entry(TransactionKind::Jcp, 6, "100", Some(30));
        let mut fee = entry(TransactionKind::Fee, 7, "0", None);
        fee.total = Some(d("250"));
        let state = replay(&[
            entry(TransactionKind::Buy, 2, "100", Some(1000)),
            div,
            jcp,
            fee,
        ]);
        assert_eq!(state.dividends, d("10500"));
        assert_eq!(state.realized, d("-250"));

        // USD lots bought at different FX: base cost uses each trade date's rate.
        let mut b1 = entry(TransactionKind::Buy, 2, "10", Some(10000));
        b1.fx = d("5");
        let mut b2 = entry(TransactionKind::Buy, 3, "10", Some(10000));
        b2.fx = d("6");
        let mut s = entry(TransactionKind::Sell, 4, "10", Some(12000));
        s.fx = d("5.5");
        let state = replay(&[b1, b2, s]);
        assert_eq!(state.avg_cost, d("10000"));
        assert_eq!(state.avg_cost_base, d("55000"));
        assert_eq!(state.realized, d("20000"));
        // 10·12000·5.5 − 10·55000
        assert_eq!(state.realized_base, d("110000"));
    }

    #[test]
    fn validation_rules() {
        use TransactionKind::*;
        assert!(validate_transaction(Buy, d("1"), None, Some(100), 0, None).is_ok());
        assert!(validate_transaction(Buy, d("0"), None, Some(100), 0, None).is_err());
        assert!(validate_transaction(Sell, d("1"), None, None, 0, None).is_err());
        assert!(validate_transaction(Buy, d("-1"), None, Some(100), 0, None).is_err());
        assert!(validate_transaction(Split, d("0"), Some(d("2")), None, 0, None).is_ok());
        assert!(validate_transaction(Split, d("0"), None, None, 0, None).is_err());
        assert!(validate_transaction(Dividend, d("0"), None, None, 0, Some(500)).is_ok());
        assert!(validate_transaction(Dividend, d("10"), None, None, 0, None).is_err());
        assert!(validate_transaction(Fee, d("0"), None, None, 0, Some(100)).is_ok());
        assert!(validate_transaction(Fee, d("0"), None, None, 0, None).is_err());
        assert!(validate_transaction(Bonus, d("5"), None, None, 0, None).is_ok());
        assert!(validate_transaction(TransferOut, d("0"), None, None, 0, None).is_err());
    }
}
