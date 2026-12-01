import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut, unwrapList } from '../../shared/api/http';
import {
  emptyMarketCandles,
  intervalForMarketRange,
  normalizeMarketCandlesResponse,
  type MarketCandlesResponse,
  type MarketRangeKey,
} from './marketModel';
import {
  emptyPortfolioHistory,
  normalizeAllocationHistory,
  normalizePortfolioHistory,
  normalizePositionsResponse,
  normalizeTransaction,
  type AllocationGrouping,
  type AllocationHistory,
  type FixedIncomeIndex,
  type PortfolioHistory,
  type PortfolioRangeKey,
  type PortfolioTransaction,
  type PositionsResponse,
  type TransactionPayload,
} from './portfolioModel';
import {
  normalizeImportBatch,
  normalizeImportResult,
  type ImportBatch,
  type ImportRequestBody,
  type ImportResult,
} from './importModel';
import {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  ASSET_CURRENCIES,
  CANDLE_RANGES,
  MONTHLY_BAR_RANGES,
  candlesToChartData,
  clampPercentage,
  computeHoldingMetrics,
  convertCurrencyCents,
  deriveWaffleSlices,
  detectAllocationDrift,
  formatFireDurationLabel,
  formatQuoteSourceBadge,
  isCachedOrManualQuoteSource,
  normalizeAllocationResponse,
  normalizeAssetCandlesResponse,
  normalizeAssetClass,
  normalizeAssetCurrency,
  normalizeCandleRange,
  normalizeFireProjection,
  normalizeMonthKey,
  normalizeMonthlyPlan,
  normalizePortfolioAsset,
  normalizePortfolioSnapshot,
  normalizeRetirementConfig,
  safeFiniteNumber,
  safeIntCents,
  sortMonthlyPlansChronologically,
  toPairedMonthBarData,
  type AllocationDriftReport,
  type AllocationResponse,
  type AssetCandlesResponse,
  type AssetClass,
  type AssetCurrency,
  type CandleRangeKey,
  type CandlestickBarDto,
  type CurrencyCode,
  type FireProjectionResponse,
  type FireTrajectoryPointDto,
  type HoldingMetrics,
  type MonthlyBarRangeKey,
  type MonthlyInvestmentPlanDto,
  type PortfolioAsset,
  type PortfolioSnapshotDto,
  type QuoteRefreshResponse,
  type RebalanceRecommendationDto,
  type RetirementConfigDto,
  type StockCycleMetrics,
  type StockCycleSelectionMode,
  type StockCycleWeightingMode,
  type WaffleTileDto,
} from './financeModel';

export {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  ASSET_CURRENCIES,
  CANDLE_RANGES,
  MONTHLY_BAR_RANGES,
  candlesToChartData,
  clampPercentage,
  computeHoldingMetrics,
  convertCurrencyCents,
  deriveWaffleSlices,
  detectAllocationDrift,
  formatFireDurationLabel,
  formatQuoteSourceBadge,
  isCachedOrManualQuoteSource,
  normalizeAllocationResponse,
  normalizeAssetCandlesResponse,
  normalizeAssetClass,
  normalizeAssetCurrency,
  normalizeCandleRange,
  normalizeFireProjection,
  normalizeMonthKey,
  normalizeMonthlyPlan,
  normalizePortfolioAsset,
  normalizePortfolioSnapshot,
  normalizeRetirementConfig,
  safeFiniteNumber,
  safeIntCents,
  sortMonthlyPlansChronologically,
  toPairedMonthBarData,
  type AllocationDriftReport,
  type AllocationResponse,
  type AssetCandlesResponse,
  type AssetClass,
  type AssetCurrency,
  type CandleRangeKey,
  type CandlestickBarDto,
  type CurrencyCode,
  type FireProjectionResponse,
  type FireTrajectoryPointDto,
  type HoldingMetrics,
  type MonthlyBarRangeKey,
  type MonthlyInvestmentPlanDto,
  type PortfolioAsset,
  type PortfolioSnapshotDto,
  type QuoteRefreshResponse,
  type RebalanceRecommendationDto,
  type RetirementConfigDto,
  type StockCycleMetrics,
  type StockCycleSelectionMode,
  type StockCycleWeightingMode,
  type WaffleTileDto,
};

export * from './marketModel';
export * from './portfolioModel';
export * from './importModel';

export interface CreatePortfolioAssetInput {
  symbol: string;
  name: string;
  asset_class: AssetClass;
  currency?: AssetCurrency;
  in_portfolio?: boolean;
  quantity?: string | number;
  avg_cost_cents?: number;
  current_price_cents?: number;
  previous_close_cents?: number | null;
  dividend_yield_pct?: string | number | null;
  target_weight_pct?: string | number;
  alert_low_cents?: number | null;
  alert_high_cents?: number | null;
  thesis_md?: string;
  fi_index?: FixedIncomeIndex | null;
  fi_rate_pct?: string | number | null;
  fi_start_date?: string | null;
  fi_maturity_date?: string | null;
}

export interface UpdatePortfolioAssetInput {
  symbol?: string;
  name?: string;
  asset_class?: AssetClass;
  currency?: AssetCurrency;
  in_portfolio?: boolean;
  quantity?: string | number;
  avg_cost_cents?: number;
  current_price_cents?: number;
  previous_close_cents?: number | null;
  dividend_yield_pct?: string | number | null;
  target_weight_pct?: string | number;
  alert_low_cents?: number | null;
  alert_high_cents?: number | null;
  thesis_md?: string;
  fi_index?: FixedIncomeIndex | null;
  fi_rate_pct?: string | number | null;
  fi_start_date?: string | null;
  fi_maturity_date?: string | null;
}

export interface UpsertMonthlyPlanInput {
  currency?: AssetCurrency;
  fx_usd_brl?: string | number;
  salary_income_cents: number;
  planned_spend_cents: number;
  actual_spend_cents?: number | null;
  planned_investment_cents: number;
  actual_invested_cents?: number;
  notes_md?: string;
}

export interface UpdateRetirementConfigInput {
  expected_real_return_pct?: string | number;
  safe_withdrawal_rate_pct?: string | number;
  override_retirement_monthly_spend_cents?: number | null;
  macro_class_targets_json?: Record<string, number>;
  current_age?: number | null;
}

export interface FireSimulationInput {
  current_net_worth_brl_cents?: number;
  monthly_contribution_brl_cents?: number;
  monthly_retirement_spend_brl_cents?: number;
  expected_real_return_pct?: string | number;
  safe_withdrawal_rate_pct?: string | number;
  current_age?: number | null;
}

export async function fetchFinanceAssets(params?: {
  in_portfolio?: boolean;
  asset_class?: AssetClass;
  currency?: AssetCurrency;
}): Promise<PortfolioAsset[]> {
  const qs = new URLSearchParams();
  if (params?.in_portfolio !== undefined) {
    qs.set('in_portfolio', String(params.in_portfolio));
  }
  if (params?.asset_class) {
    qs.set('asset_class', params.asset_class);
  }
  if (params?.currency) {
    qs.set('currency', params.currency);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiGet<any>(`/api/finance/assets${suffix}`);
  const rawList = unwrapList<any>(res, ['assets', 'items']);
  return rawList.map((item) => normalizePortfolioAsset(item));
}

export async function fetchFinanceAssetById(id: string): Promise<PortfolioAsset> {
  const res = await apiGet<any>(`/api/finance/assets/${encodeURIComponent(id)}`);
  return normalizePortfolioAsset(res?.asset ?? res?.data ?? res);
}

export async function createFinanceAsset(input: CreatePortfolioAssetInput): Promise<PortfolioAsset> {
  const body = {
    ...input,
    symbol: input.symbol.trim().toUpperCase(),
    name: input.name.trim(),
    quantity: input.quantity !== undefined ? String(input.quantity) : '0',
    target_weight_pct:
      input.target_weight_pct !== undefined ? String(input.target_weight_pct) : '0',
    dividend_yield_pct:
      input.dividend_yield_pct !== undefined && input.dividend_yield_pct !== null
        ? String(input.dividend_yield_pct)
        : null,
    ...(input.fi_rate_pct !== undefined
      ? { fi_rate_pct: input.fi_rate_pct === null ? null : String(input.fi_rate_pct) }
      : {}),
  };
  const res = await apiPost<any>('/api/finance/assets', body);
  return normalizePortfolioAsset(res?.asset ?? res?.data ?? res);
}

export async function updateFinanceAsset(
  id: string,
  input: UpdatePortfolioAssetInput,
): Promise<PortfolioAsset> {
  const body: Record<string, unknown> = { ...input };
  if (input.symbol !== undefined) {
    body.symbol = input.symbol.trim().toUpperCase();
  }
  if (input.name !== undefined) {
    body.name = input.name.trim();
  }
  if (input.quantity !== undefined) {
    body.quantity = String(input.quantity);
  }
  if (input.target_weight_pct !== undefined) {
    body.target_weight_pct = String(input.target_weight_pct);
  }
  if (input.dividend_yield_pct !== undefined && input.dividend_yield_pct !== null) {
    body.dividend_yield_pct = String(input.dividend_yield_pct);
  }
  if (input.fi_rate_pct !== undefined && input.fi_rate_pct !== null) {
    body.fi_rate_pct = String(input.fi_rate_pct);
  }
  const res = await apiPut<any>(`/api/finance/assets/${encodeURIComponent(id)}`, body);
  return normalizePortfolioAsset(res?.asset ?? res?.data ?? res);
}

export async function deleteFinanceAsset(id: string): Promise<{ id: string; deleted: boolean }> {
  const res = await apiDelete<any>(`/api/finance/assets/${encodeURIComponent(id)}`);
  return {
    id: String(res?.id ?? id),
    deleted: Boolean(res?.deleted ?? true),
  };
}

/**
 * Fetches OHLCV candles for an asset.
 * CRITICAL: Always passes `?range=${encodeURIComponent(safeRange)}` (default `'1M'`).
 */
export async function fetchAssetCandles(
  id: string,
  range: CandleRangeKey = '1M',
  fallbackSymbol = 'NO_ASSETS',
): Promise<AssetCandlesResponse> {
  const safeRange = normalizeCandleRange(range);
  const res = await apiGet<any>(
    `/api/finance/assets/${encodeURIComponent(id)}/candles?range=${encodeURIComponent(safeRange)}`,
  );
  return normalizeAssetCandlesResponse(res, fallbackSymbol, safeRange);
}

export async function refreshFinanceQuotes(): Promise<QuoteRefreshResponse> {
  const res = await apiPost<any>('/api/finance/quotes/refresh', {});
  const payload = res?.data && typeof res.data === 'object' ? res.data : res;
  return {
    refreshed_count: Math.max(0, safeIntCents(payload?.refreshed_count, 0)),
    fx_usd_brl: Math.max(0.01, safeFiniteNumber(payload?.fx_usd_brl, 5.0)).toFixed(4),
    fx_source: String(payload?.fx_source ?? 'cached').trim() || 'cached',
    refreshed_at: String(payload?.refreshed_at ?? new Date().toISOString()),
  };
}

export async function fetchFinanceAllocation(
  baseCurrency: AssetCurrency = 'BRL',
  investableSurplusCents?: number,
): Promise<AllocationResponse> {
  const qs = new URLSearchParams();
  qs.set('base_currency', normalizeAssetCurrency(baseCurrency));
  if (investableSurplusCents !== undefined && Number.isFinite(investableSurplusCents)) {
    const clampedSurplus = Math.max(0, Math.round(investableSurplusCents));
    qs.set('investable_surplus_cents', String(clampedSurplus));
  }
  const res = await apiGet<any>(`/api/finance/allocation?${qs.toString()}`);
  return normalizeAllocationResponse(res);
}

export async function fetchMonthlyPlans(limit = 24): Promise<MonthlyInvestmentPlanDto[]> {
  const res = await apiGet<any>(`/api/finance/monthly-plans?limit=${encodeURIComponent(String(limit))}`);
  const list = unwrapList<any>(res, ['plans', 'monthly_plans', 'sheets']);
  return list.map((item) => normalizeMonthlyPlan(item));
}

export async function fetchMonthlyPlan(month: string): Promise<MonthlyInvestmentPlanDto> {
  const cleanMonth = normalizeMonthKey(month);
  const res = await apiGet<any>(`/api/finance/monthly-plans/${encodeURIComponent(cleanMonth)}`);
  return normalizeMonthlyPlan(res);
}

export async function upsertMonthlyPlan(
  month: string,
  input: UpsertMonthlyPlanInput,
): Promise<MonthlyInvestmentPlanDto> {
  const cleanMonth = normalizeMonthKey(month);
  const body = {
    currency: normalizeAssetCurrency(input.currency),
    ...(input.fx_usd_brl !== undefined ? { fx_usd_brl: String(input.fx_usd_brl) } : {}),
    salary_income_cents: Math.max(0, safeIntCents(input.salary_income_cents, 0)),
    planned_spend_cents: Math.max(0, safeIntCents(input.planned_spend_cents, 0)),
    actual_spend_cents:
      input.actual_spend_cents !== undefined && input.actual_spend_cents !== null
        ? Math.max(0, safeIntCents(input.actual_spend_cents, 0))
        : null,
    planned_investment_cents: Math.max(0, safeIntCents(input.planned_investment_cents, 0)),
    actual_invested_cents: Math.max(0, safeIntCents(input.actual_invested_cents, 0)),
    notes_md: input.notes_md ?? '',
  };
  const res = await apiPut<any>(`/api/finance/monthly-plans/${encodeURIComponent(cleanMonth)}`, body);
  return normalizeMonthlyPlan(res);
}

export async function fetchRetirementProjection(): Promise<FireProjectionResponse> {
  const res = await apiGet<any>('/api/finance/retirement');
  return normalizeFireProjection(res);
}

export async function fetchRetirementConfig(): Promise<RetirementConfigDto> {
  const res = await apiGet<any>('/api/finance/retirement/config');
  return normalizeRetirementConfig(res);
}

export async function updateRetirementConfig(
  input: UpdateRetirementConfigInput,
): Promise<RetirementConfigDto> {
  const body: Record<string, unknown> = {};
  if (input.expected_real_return_pct !== undefined) {
    body.expected_real_return_pct = String(input.expected_real_return_pct);
  }
  if (input.safe_withdrawal_rate_pct !== undefined) {
    body.safe_withdrawal_rate_pct = String(input.safe_withdrawal_rate_pct);
  }
  if (input.override_retirement_monthly_spend_cents !== undefined) {
    body.override_retirement_monthly_spend_cents = input.override_retirement_monthly_spend_cents;
  }
  if (input.macro_class_targets_json !== undefined) {
    body.macro_class_targets_json = input.macro_class_targets_json;
  }
  if (input.current_age !== undefined) {
    body.current_age = input.current_age;
  }
  const res = await apiPut<any>('/api/finance/retirement/config', body);
  return normalizeRetirementConfig(res);
}

export async function simulateFireProjection(
  input: FireSimulationInput,
): Promise<FireProjectionResponse> {
  const body: Record<string, unknown> = {};
  if (input.current_net_worth_brl_cents !== undefined) {
    body.current_net_worth_brl_cents = Math.max(0, safeIntCents(input.current_net_worth_brl_cents, 0));
  }
  if (input.monthly_contribution_brl_cents !== undefined) {
    body.monthly_contribution_brl_cents = Math.max(
      0,
      safeIntCents(input.monthly_contribution_brl_cents, 0),
    );
  }
  if (input.monthly_retirement_spend_brl_cents !== undefined) {
    body.monthly_retirement_spend_brl_cents = Math.max(
      0,
      safeIntCents(input.monthly_retirement_spend_brl_cents, 0),
    );
  }
  if (input.expected_real_return_pct !== undefined) {
    body.expected_real_return_pct = String(input.expected_real_return_pct);
  }
  if (input.safe_withdrawal_rate_pct !== undefined) {
    body.safe_withdrawal_rate_pct = String(input.safe_withdrawal_rate_pct);
  }
  if (input.current_age !== undefined) {
    body.current_age = input.current_age;
  }
  const res = await apiPost<any>('/api/finance/retirement/simulate', body);
  return normalizeFireProjection(res);
}

export async function fetchPortfolioSnapshots(limit = 90): Promise<PortfolioSnapshotDto[]> {
  const res = await apiGet<any>(`/api/finance/snapshots?limit=${encodeURIComponent(String(limit))}`);
  const list = unwrapList<any>(res, ['snapshots', 'items']);
  return list.map((item) => normalizePortfolioSnapshot(item));
}

export async function createPortfolioSnapshot(
  snapshotDate?: string,
): Promise<PortfolioSnapshotDto> {
  const body = snapshotDate ? { snapshot_date: snapshotDate } : {};
  const res = await apiPost<any>('/api/finance/snapshots', body);
  return normalizePortfolioSnapshot(res);
}

// ---------------------------------------------------------------------------
// Market data, portfolio views, transactions ledger and imports
// ---------------------------------------------------------------------------

/** True for the backend's "market data disabled" answer (503 `market_data_disabled`). */
export function isMarketDataDisabledError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  const body = err.body;
  const code = body && typeof body === 'object' ? String(body.error ?? body.code ?? body.message ?? '') : String(body ?? '');
  return err.status === 503 && (code.includes('market_data_disabled') || /market data is disabled/i.test(err.message));
}

/**
 * Real candles for one symbol (app symbol or provider symbol). A 503 `market_data_disabled`
 * resolves to an empty, `disabled` series instead of throwing.
 */
export async function fetchMarketCandles(
  symbol: string,
  range: MarketRangeKey,
  currency: AssetCurrency = 'BRL',
): Promise<MarketCandlesResponse> {
  const interval = intervalForMarketRange(range);
  const qs = new URLSearchParams({ symbol, interval, range });
  try {
    const res = await apiGet<any>(`/api/finance/market/candles?${qs.toString()}`);
    return normalizeMarketCandlesResponse(res, { symbol, currency, interval });
  } catch (err) {
    if (isMarketDataDisabledError(err)) return emptyMarketCandles(symbol, currency, interval, true);
    throw err;
  }
}

export interface MarketRefreshResponse {
  refreshed: number;
  failed: Array<{ symbol: string; error: string }>;
  as_of: string | null;
  disabled: boolean;
}

export async function refreshMarketData(symbols?: string[]): Promise<MarketRefreshResponse> {
  try {
    const res = await apiPost<any>('/api/finance/market/refresh', symbols && symbols.length > 0 ? { symbols } : {});
    const payload = res?.data && typeof res.data === 'object' ? res.data : res;
    const failed: any[] = Array.isArray(payload?.failed) ? payload.failed : [];
    return {
      refreshed: Math.max(0, safeIntCents(Array.isArray(payload?.refreshed) ? payload.refreshed.length : payload?.refreshed, 0)),
      failed: failed.map((f) => ({ symbol: String(f?.symbol ?? ''), error: String(f?.error ?? '') })),
      as_of: payload?.as_of ? String(payload.as_of) : null,
      disabled: false,
    };
  } catch (err) {
    if (isMarketDataDisabledError(err)) return { refreshed: 0, failed: [], as_of: null, disabled: true };
    throw err;
  }
}

export async function fetchPortfolioPositions(currency: AssetCurrency = 'BRL'): Promise<PositionsResponse> {
  const res = await apiGet<any>(`/api/finance/portfolio/positions?currency=${encodeURIComponent(currency)}`);
  return normalizePositionsResponse(res, currency);
}

export async function fetchPortfolioHistory(
  range: PortfolioRangeKey,
  currency: AssetCurrency = 'BRL',
): Promise<PortfolioHistory> {
  const qs = new URLSearchParams({ range, currency });
  try {
    const res = await apiGet<any>(`/api/finance/portfolio/history?${qs.toString()}`);
    return normalizePortfolioHistory(res, currency);
  } catch (err) {
    if (isMarketDataDisabledError(err)) return emptyPortfolioHistory(currency, true);
    throw err;
  }
}

export async function fetchAllocationHistory(
  range: PortfolioRangeKey,
  currency: AssetCurrency = 'BRL',
  by: AllocationGrouping = 'class',
): Promise<AllocationHistory> {
  const qs = new URLSearchParams({ range, currency, by });
  const res = await apiGet<any>(`/api/finance/portfolio/allocation-history?${qs.toString()}`);
  return normalizeAllocationHistory(res);
}

export async function fetchTransactions(
  params: { asset_id?: string; from?: string; to?: string } = {},
  assets: PortfolioAsset[] = [],
): Promise<PortfolioTransaction[]> {
  const qs = new URLSearchParams();
  if (params.asset_id) qs.set('asset_id', params.asset_id);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiGet<any>(`/api/finance/transactions${suffix}`);
  return unwrapList<any>(res, ['transactions', 'items']).map((t) => normalizeTransaction(t, assets));
}

function unwrapTransaction(res: any, assets: PortfolioAsset[]): PortfolioTransaction {
  return normalizeTransaction(res?.transaction ?? res?.data ?? res, assets);
}

export async function createTransaction(
  body: TransactionPayload,
  assets: PortfolioAsset[] = [],
): Promise<PortfolioTransaction> {
  return unwrapTransaction(await apiPost<any>('/api/finance/transactions', body), assets);
}

export async function updateTransaction(
  id: string,
  body: Partial<TransactionPayload>,
  assets: PortfolioAsset[] = [],
): Promise<PortfolioTransaction> {
  return unwrapTransaction(
    await apiPatch<any>(`/api/finance/transactions/${encodeURIComponent(id)}`, body),
    assets,
  );
}

export async function deleteTransaction(id: string): Promise<void> {
  await apiDelete<any>(`/api/finance/transactions/${encodeURIComponent(id)}`);
}

export async function importTransactions(body: ImportRequestBody): Promise<ImportResult> {
  const res = await apiPost<any>('/api/finance/transactions/import', body);
  return normalizeImportResult(res, body.dry_run);
}

export async function fetchImportBatches(): Promise<ImportBatch[]> {
  const res = await apiGet<any>('/api/finance/transactions/imports');
  return unwrapList<any>(res, ['imports', 'batches', 'items']).map((b) => normalizeImportBatch(b));
}

/** Undoes an import: deletes its transactions (and the assets it created, if unused) → counts. */
export async function deleteImportBatch(batchId: string): Promise<{ deleted: number; deleted_assets: number }> {
  const res = await apiDelete<any>(`/api/finance/transactions/imports/${encodeURIComponent(batchId)}`);
  const payload = res?.data && typeof res.data === 'object' ? res.data : res;
  return {
    deleted: Math.max(0, safeIntCents(payload?.deleted, 0)),
    deleted_assets: Math.max(0, safeIntCents(payload?.deleted_assets, 0)),
  };
}

/** Same-origin download of the generic import template (header + example rows). */
export const TRANSACTIONS_TEMPLATE_PATH = '/api/finance/transactions/template.csv';
