import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePrivacyMask } from '@hermes/ui';
import { UUID_RE } from '../../../shared/api/http';
import {
  candlesToChartData,
  computeHoldingMetrics,
  createFinanceAsset,
  createPortfolioSnapshot,
  deleteFinanceAsset,
  deriveWaffleSlices,
  detectAllocationDrift,
  fetchAssetCandles,
  fetchFinanceAllocation,
  fetchFinanceAssets,
  fetchMonthlyPlans,
  fetchPortfolioSnapshots,
  fetchRetirementProjection,
  formatFireDurationLabel,
  isCachedOrManualQuoteSource,
  refreshFinanceQuotes,
  safeFiniteNumber,
  safeIntCents,
  simulateFireProjection,
  sortMonthlyPlansChronologically,
  toPairedMonthBarData,
  updateFinanceAsset,
  updateRetirementConfig,
  upsertMonthlyPlan,
  type AssetClass,
  type AssetCurrency,
  type CandleRangeKey,
  type FireProjectionResponse,
  type MonthlyBarRangeKey,
  type PortfolioAsset,
} from '../api';
import { EMPTY_FIXED_INCOME, fixedIncomePayload, type FixedIncomeValues } from '../components/FixedIncomeFields';

/**
 * State, queries, mutations and derived values of the Finance Operator page (`/finance`): the
 * holdings/watchlist CRUD, the allocation + buy-only rebalancer, the FIRE what-if simulator, the
 * macro monthly planner and the selected asset's candles, thesis and alert bands.
 */
export function useFinanceData() {
  const queryClient = useQueryClient();
  const { isMasked, toggleMask } = usePrivacyMask();

  const [baseCurrency, setBaseCurrency] = useState<AssetCurrency>('BRL');
  const [surplusInputCents, setSurplusInputCents] = useState<number>(500000);
  const [selectedAssetId, setSelectedAssetId] = useState<string>('');
  const [candleRange, setCandleRange] = useState<CandleRangeKey>('1M');
  const [barRange, setBarRange] = useState<MonthlyBarRangeKey>('6M');
  const [barMode, setBarMode] = useState<'spend' | 'investment'>('spend');

  // Asset CRUD state
  const [showAssetForm, setShowAssetForm] = useState<boolean>(false);
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [assetSymbol, setAssetSymbol] = useState<string>('');
  const [assetName, setAssetName] = useState<string>('');
  const [assetClass, setAssetClass] = useState<AssetClass>('br_equity');
  const [assetCurrency, setAssetCurrency] = useState<AssetCurrency>('BRL');
  const [assetInPortfolio, setAssetInPortfolio] = useState<boolean>(true);
  const [assetQuantity, setAssetQuantity] = useState<string>('10');
  const [assetAvgCostCents, setAssetAvgCostCents] = useState<string>('3500');
  const [assetPriceCents, setAssetPriceCents] = useState<string>('3800');
  const [assetTargetWeightPct, setAssetTargetWeightPct] = useState<string>('20');
  const [assetAlertLowCents, setAssetAlertLowCents] = useState<string>('');
  const [assetAlertHighCents, setAssetAlertHighCents] = useState<string>('');
  const [assetThesisMd, setAssetThesisMd] = useState<string>('');
  const [assetFixedIncome, setAssetFixedIncome] = useState<FixedIncomeValues>(EMPTY_FIXED_INCOME);

  // Selected Asset Thesis & Alert Drawer state
  const [drawerThesisMd, setDrawerThesisMd] = useState<string>('');
  const [drawerAlertLowCents, setDrawerAlertLowCents] = useState<string>('');
  const [drawerAlertHighCents, setDrawerAlertHighCents] = useState<string>('');

  // Monthly Macro Plan (REF-07) form state
  const [planMonth, setPlanMonth] = useState<string>('2026-04');
  const [planSalaryCents, setPlanSalaryCents] = useState<string>('2500000');
  const [planPlannedSpendCents, setPlanPlannedSpendCents] = useState<string>('1200000');
  const [planActualSpendCents, setPlanActualSpendCents] = useState<string>('1100000');
  const [planPlannedInvestCents, setPlanPlannedInvestCents] = useState<string>('1300000');
  const [planActualInvestedCents, setPlanActualInvestedCents] = useState<string>('1400000');
  const [planNotesMd, setPlanNotesMd] = useState<string>('');

  // FIRE What-If & Config state
  const [simMonthlySpendCents, setSimMonthlySpendCents] = useState<number>(1000000);
  const [simMonthlyContribCents, setSimMonthlyContribCents] = useState<number>(1400000);
  const [simRealReturnPct, setSimRealReturnPct] = useState<number>(6.5);
  const [simSwrPct, setSimSwrPct] = useState<number>(4.0);
  const [simCurrentAge, setSimCurrentAge] = useState<number>(32);
  const [simulatedFire, setSimulatedFire] = useState<FireProjectionResponse | null>(null);

  // Status / Error Banner
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [lastQuoteSource, setLastQuoteSource] = useState<string>('cached');

  // Queries
  const { data: assets = [], isFetched: assetsLoaded } = useQuery({
    queryKey: ['finance-assets'],
    queryFn: async () => {
      try {
        return await fetchFinanceAssets();
      } catch {
        return [];
      }
    },
  });

  const { data: allocation } = useQuery({
    queryKey: ['finance-allocation', baseCurrency, surplusInputCents],
    queryFn: async () => {
      try {
        return await fetchFinanceAllocation(baseCurrency, surplusInputCents);
      } catch {
        return null;
      }
    },
  });

  const { data: retirement } = useQuery({
    queryKey: ['finance-retirement'],
    queryFn: async () => {
      try {
        return await fetchRetirementProjection();
      } catch {
        return null;
      }
    },
  });

  const { data: monthlyPlans = [] } = useQuery({
    queryKey: ['finance-monthly-plans'],
    queryFn: async () => {
      try {
        return await fetchMonthlyPlans(24);
      } catch {
        return [];
      }
    },
  });

  const { data: snapshots = [] } = useQuery({
    queryKey: ['finance-snapshots'],
    queryFn: async () => {
      try {
        return await fetchPortfolioSnapshots(30);
      } catch {
        return [];
      }
    },
  });

  const holdings = useMemo(
    () => assets.filter((a) => a && a.in_portfolio),
    [assets],
  );
  /** No assets at all (after the first load): the page shows the import / add empty state. */
  const hasNoAssets = assetsLoaded && assets.length === 0;
  const watchlist = useMemo(
    () => assets.filter((a) => a && !a.in_portfolio),
    [assets],
  );

  // Resolve active selected asset
  const resolvedSelectedAsset: PortfolioAsset | null = useMemo(() => {
    if (selectedAssetId) {
      const found = assets.find((a) => a.id === selectedAssetId || a.symbol === selectedAssetId);
      if (found) return found;
    }
    return holdings[0] ?? assets[0] ?? null;
  }, [assets, holdings, selectedAssetId]);

  const activeAssetUuid = useMemo(() => {
    const rawId = String(resolvedSelectedAsset?.id || '').trim();
    return UUID_RE.test(rawId) ? rawId : '';
  }, [resolvedSelectedAsset]);

  // Sync thesis & alert inputs when selected asset changes
  useEffect(() => {
    if (resolvedSelectedAsset) {
      setDrawerThesisMd(resolvedSelectedAsset.thesis_md ?? '');
      setDrawerAlertLowCents(
        resolvedSelectedAsset.alert_low_cents !== null
          ? String(resolvedSelectedAsset.alert_low_cents)
          : '',
      );
      setDrawerAlertHighCents(
        resolvedSelectedAsset.alert_high_cents !== null
          ? String(resolvedSelectedAsset.alert_high_cents)
          : '',
      );
    }
  }, [resolvedSelectedAsset?.id]);

  // Sync FIRE What-If defaults from retirement query
  useEffect(() => {
    if (retirement) {
      setSimMonthlySpendCents(
        safeIntCents(
          retirement.config?.override_retirement_monthly_spend_cents ??
            retirement.monthly_retirement_spend_brl_cents,
          1000000,
        ),
      );
      setSimMonthlyContribCents(
        safeIntCents(retirement.monthly_contribution_brl_cents, 1400000),
      );
      setSimRealReturnPct(
        safeFiniteNumber(retirement.config?.expected_real_return_pct, 6.5),
      );
      setSimSwrPct(
        Math.max(0.5, safeFiniteNumber(retirement.config?.safe_withdrawal_rate_pct, 4.0)),
      );
      setSimCurrentAge(safeIntCents(retirement.config?.current_age, 32));
    }
  }, [retirement?.config?.updated_at]);

  const { data: candlesResponse } = useQuery({
    queryKey: ['finance-candles', activeAssetUuid, candleRange],
    queryFn: async () => {
      if (!activeAssetUuid) return null;
      try {
        return await fetchAssetCandles(
          activeAssetUuid,
          candleRange,
          resolvedSelectedAsset?.symbol || 'NO_ASSETS',
        );
      } catch {
        return null;
      }
    },
    enabled: Boolean(activeAssetUuid),
  });

  const candleData = useMemo(
    () => candlesToChartData(candlesResponse?.candles ?? []),
    [candlesResponse],
  );

  // Determine quote source (LIVE vs CACHED/MANUAL/SEEDED)
  const isSelectedQuoteCached = useMemo(() => {
    if (candlesResponse?.quote_source) {
      return isCachedOrManualQuoteSource(candlesResponse.quote_source);
    }
    if (resolvedSelectedAsset?.quote_source) {
      return isCachedOrManualQuoteSource(resolvedSelectedAsset.quote_source);
    }
    return true;
  }, [candlesResponse?.quote_source, resolvedSelectedAsset?.quote_source]);

  /** Where the selected asset's candles came from (`yahoo`, `synthetic_fallback`, …). */
  const candleSource = candlesResponse?.source ?? null;

  const fxUsdBrl = useMemo(
    () => Math.max(0.01, safeFiniteNumber(allocation?.fx_usd_brl, 5.0)),
    [allocation?.fx_usd_brl],
  );

  const computedPortfolioTotals = useMemo(() => {
    let brlSum = 0;
    let usdSum = 0;
    for (const h of holdings) {
      const m = computeHoldingMetrics(h, fxUsdBrl);
      brlSum += m.valueBrlCents;
      usdSum += m.valueUsdCents;
    }
    return { brlSum, usdSum };
  }, [holdings, fxUsdBrl]);

  const totalBrlCents = safeIntCents(
    allocation?.total_brl_cents ??
      retirement?.current_net_worth_brl_cents ??
      computedPortfolioTotals.brlSum,
    0,
  );
  const totalUsdCents = safeIntCents(
    allocation?.total_usd_cents ?? computedPortfolioTotals.usdSum,
    0,
  );

  const activeFire = simulatedFire ?? retirement;
  const fiProgressPct = safeFiniteNumber(
    activeFire?.fi_progress_pct ?? activeFire?.progress_pct,
    0,
  );
  const passiveCoveragePct = safeFiniteNumber(
    activeFire?.passive_income_coverage_pct,
    0,
  );
  const fiTargetBrlCents = safeIntCents(
    activeFire?.fi_target_brl_cents ?? activeFire?.fire_number_cents,
    0,
  );
  const coastFireBrlCents = safeIntCents(activeFire?.coast_fire_cents, 0);
  const durationLabel = formatFireDurationLabel(activeFire);

  const waffleSlices = useMemo(
    () => deriveWaffleSlices(allocation, assets, fxUsdBrl),
    [allocation, assets, fxUsdBrl],
  );

  const driftReport = useMemo(
    () => detectAllocationDrift(assets, allocation, fxUsdBrl),
    [assets, allocation, fxUsdBrl],
  );

  const sortedMonthlyPlans = useMemo(
    () => sortMonthlyPlansChronologically(monthlyPlans),
    [monthlyPlans],
  );

  const monthlyBarData = useMemo(
    () => toPairedMonthBarData(monthlyPlans, barMode),
    [monthlyPlans, barMode],
  );

  const latestMonthlyPlan = useMemo(
    () =>
      sortedMonthlyPlans.length > 0
        ? sortedMonthlyPlans[sortedMonthlyPlans.length - 1]!
        : null,
    [sortedMonthlyPlans],
  );

  // Mutations (all wrapped in try/catch in handlers)
  const refreshQuotesMutation = useMutation({
    mutationFn: () => refreshFinanceQuotes(),
    onSuccess: (res) => {
      setLastQuoteSource(res.fx_source || 'cached');
      setStatusBanner(
        `QUOTES & FX REFRESHED (${res.refreshed_count} ASSETS // USD/BRL ${res.fx_usd_brl} // SOURCE: ${String(res.fx_source || 'cached').toUpperCase()})`,
      );
      setErrorBanner(null);
      queryClient.invalidateQueries({ queryKey: ['finance-assets'] });
      queryClient.invalidateQueries({ queryKey: ['finance-allocation'] });
      queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
      queryClient.invalidateQueries({ queryKey: ['finance-candles'] });
    },
  });

  const saveAssetMutation = useMutation({
    mutationFn: async () => {
      const symbolTrimmed = assetSymbol.trim().toUpperCase();
      const nameTrimmed = assetName.trim();
      if (!symbolTrimmed || !nameTrimmed) {
        throw new Error('Symbol and Name are required.');
      }
      const qtyNum = safeFiniteNumber(assetQuantity, 0);
      const avgCost = safeIntCents(assetAvgCostCents, 0);
      const currPrice = safeIntCents(assetPriceCents, 0);
      const targetWeight = safeFiniteNumber(assetTargetWeightPct, 0);

      if (qtyNum < 0 || avgCost < 0 || currPrice < 0) {
        throw new Error('Quantity, average cost, and price must be non-negative.');
      }
      if (targetWeight < 0 || targetWeight > 100) {
        throw new Error('Target weight percentage must be between 0 and 100.');
      }

      const alertLow =
        assetAlertLowCents.trim() !== '' ? safeIntCents(assetAlertLowCents, 0) : null;
      const alertHigh =
        assetAlertHighCents.trim() !== '' ? safeIntCents(assetAlertHighCents, 0) : null;
      if (alertLow !== null && alertHigh !== null && alertLow > alertHigh) {
        throw new Error('Alert low price cannot exceed alert high price.');
      }

      const payload = {
        symbol: symbolTrimmed,
        name: nameTrimmed,
        asset_class: assetClass,
        currency: assetCurrency,
        in_portfolio: assetInPortfolio,
        quantity: String(assetInPortfolio ? qtyNum : 0),
        avg_cost_cents: assetInPortfolio ? avgCost : 0,
        current_price_cents: currPrice,
        target_weight_pct: String(assetInPortfolio ? targetWeight : 0),
        alert_low_cents: alertLow,
        alert_high_cents: alertHigh,
        thesis_md: assetThesisMd,
        ...(assetClass === 'br_fixed_income'
          ? fixedIncomePayload(assetFixedIncome)
          : { fi_index: null, fi_rate_pct: null, fi_start_date: null, fi_maturity_date: null }),
      };

      if (editingAssetId) {
        return await updateFinanceAsset(editingAssetId, payload);
      }
      return await createFinanceAsset(payload);
    },
    onSuccess: (saved) => {
      setSelectedAssetId(saved.id);
      setShowAssetForm(false);
      setEditingAssetId(null);
      setErrorBanner(null);
      setStatusBanner(`SAVED ASSET ${saved.symbol} (${saved.in_portfolio ? 'HOLDING' : 'WATCHLIST'})`);
      queryClient.invalidateQueries({ queryKey: ['finance-assets'] });
      queryClient.invalidateQueries({ queryKey: ['finance-allocation'] });
      queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
    },
  });

  const promoteAssetMutation = useMutation({
    mutationFn: (asset: PortfolioAsset) =>
      updateFinanceAsset(asset.id, {
        in_portfolio: true,
        quantity: '1',
        avg_cost_cents: Math.max(0, safeIntCents(asset.current_price_cents, 0)),
      }),
    onSuccess: (updated) => {
      setSelectedAssetId(updated.id);
      setErrorBanner(null);
      setStatusBanner(`PROMOTED ${updated.symbol} FROM WATCHLIST TO ACTIVE HOLDINGS`);
      queryClient.invalidateQueries({ queryKey: ['finance-assets'] });
      queryClient.invalidateQueries({ queryKey: ['finance-allocation'] });
      queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
    },
  });

  const deleteAssetMutation = useMutation({
    mutationFn: (id: string) => deleteFinanceAsset(id),
    onSuccess: () => {
      setErrorBanner(null);
      setStatusBanner('ASSET REMOVED');
      queryClient.invalidateQueries({ queryKey: ['finance-assets'] });
      queryClient.invalidateQueries({ queryKey: ['finance-allocation'] });
      queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
    },
  });

  const saveThesisAndAlertsMutation = useMutation({
    mutationFn: async () => {
      if (!resolvedSelectedAsset) {
        throw new Error('Select an asset first.');
      }
      const alertLow =
        drawerAlertLowCents.trim() !== '' ? safeIntCents(drawerAlertLowCents, 0) : null;
      const alertHigh =
        drawerAlertHighCents.trim() !== '' ? safeIntCents(drawerAlertHighCents, 0) : null;
      if (alertLow !== null && alertHigh !== null && alertLow > alertHigh) {
        throw new Error('Alert low threshold cannot exceed alert high threshold.');
      }
      return await updateFinanceAsset(resolvedSelectedAsset.id, {
        thesis_md: drawerThesisMd,
        alert_low_cents: alertLow,
        alert_high_cents: alertHigh,
      });
    },
    onSuccess: (updated) => {
      setErrorBanner(null);
      setStatusBanner(`UPDATED THESIS & ALERTS FOR ${updated.symbol}`);
      queryClient.invalidateQueries({ queryKey: ['finance-assets'] });
    },
  });

  const saveMonthlyPlanMutation = useMutation({
    mutationFn: () =>
      upsertMonthlyPlan(planMonth, {
        currency: 'BRL',
        salary_income_cents: safeIntCents(planSalaryCents, 0),
        planned_spend_cents: safeIntCents(planPlannedSpendCents, 0),
        actual_spend_cents:
          planActualSpendCents.trim() !== '' ? safeIntCents(planActualSpendCents, 0) : null,
        planned_investment_cents: safeIntCents(planPlannedInvestCents, 0),
        actual_invested_cents: safeIntCents(planActualInvestedCents, 0),
        notes_md: planNotesMd,
      }),
    onSuccess: (saved) => {
      setSurplusInputCents(saved.investable_surplus_cents);
      setErrorBanner(null);
      setStatusBanner(`SAVED MACRO PLAN FOR ${saved.month}`);
      queryClient.invalidateQueries({ queryKey: ['finance-monthly-plans'] });
      queryClient.invalidateQueries({ queryKey: ['finance-allocation'] });
      queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
    },
  });

  const createSnapshotMutation = useMutation({
    mutationFn: () => createPortfolioSnapshot(),
    onSuccess: (snap) => {
      setErrorBanner(null);
      setStatusBanner(`CAPTURED NET WORTH SNAPSHOT (${snap.snapshot_date})`);
      queryClient.invalidateQueries({ queryKey: ['finance-snapshots'] });
    },
  });

  const simulateFireMutation = useMutation({
    mutationFn: () =>
      simulateFireProjection({
        current_net_worth_brl_cents: totalBrlCents,
        monthly_contribution_brl_cents: simMonthlyContribCents,
        monthly_retirement_spend_brl_cents: simMonthlySpendCents,
        expected_real_return_pct: simRealReturnPct.toFixed(2),
        safe_withdrawal_rate_pct: simSwrPct.toFixed(2),
        current_age: simCurrentAge,
      }),
    onSuccess: (simResult) => {
      setSimulatedFire(simResult);
      setErrorBanner(null);
      setStatusBanner('RAN STATELESS WHAT-IF FIRE SIMULATION');
    },
  });

  const saveRetirementConfigMutation = useMutation({
    mutationFn: () =>
      updateRetirementConfig({
        expected_real_return_pct: simRealReturnPct.toFixed(2),
        safe_withdrawal_rate_pct: simSwrPct.toFixed(2),
        override_retirement_monthly_spend_cents: simMonthlySpendCents,
        current_age: simCurrentAge,
      }),
    onSuccess: () => {
      setSimulatedFire(null);
      setErrorBanner(null);
      setStatusBanner('SAVED RETIREMENT CONFIGURATION');
      queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
    },
  });

  const handleSelectAsset = (assetId: string) => {
    setSelectedAssetId(assetId);
  };

  const handleOpenEditAsset = (asset: PortfolioAsset) => {
    setEditingAssetId(asset.id);
    setAssetSymbol(asset.symbol);
    setAssetName(asset.name);
    setAssetClass(asset.asset_class);
    setAssetCurrency(asset.currency);
    setAssetInPortfolio(asset.in_portfolio);
    setAssetQuantity(asset.quantity);
    setAssetAvgCostCents(String(asset.avg_cost_cents));
    setAssetPriceCents(String(asset.current_price_cents));
    setAssetTargetWeightPct(asset.target_weight_pct);
    setAssetAlertLowCents(asset.alert_low_cents !== null ? String(asset.alert_low_cents) : '');
    setAssetAlertHighCents(asset.alert_high_cents !== null ? String(asset.alert_high_cents) : '');
    setAssetThesisMd(asset.thesis_md ?? '');
    setAssetFixedIncome({
      fi_index: asset.fi_index ?? '',
      fi_rate_pct: asset.fi_rate_pct ?? '',
      fi_start_date: asset.fi_start_date ?? '',
      fi_maturity_date: asset.fi_maturity_date ?? '',
    });
    setShowAssetForm(true);
  };

  const handleRefreshQuotes = async () => {
    try {
      await refreshQuotesMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to refresh quotes.'));
    }
  };

  const handleSaveAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveAssetMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to save asset.'));
    }
  };

  const handlePromoteAsset = async (asset: PortfolioAsset) => {
    try {
      await promoteAssetMutation.mutateAsync(asset);
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to promote watchlist item.'));
    }
  };

  const handleDeleteAsset = async (id: string) => {
    try {
      await deleteAssetMutation.mutateAsync(id);
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to delete asset.'));
    }
  };

  const handleSaveThesisAndAlerts = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveThesisAndAlertsMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to update thesis & alerts.'));
    }
  };

  const handleSaveMonthlyPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await saveMonthlyPlanMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to save monthly macro plan.'));
    }
  };

  const handleCaptureSnapshot = async () => {
    try {
      await createSnapshotMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to capture snapshot.'));
    }
  };

  const handleRunSimulation = async () => {
    try {
      await simulateFireMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to run FIRE simulation.'));
    }
  };

  const handleSaveRetirementConfig = async () => {
    try {
      await saveRetirementConfigMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to save retirement config.'));
    }
  };

  return {
    isMasked,
    toggleMask,
    baseCurrency,
    setBaseCurrency,
    surplusInputCents,
    setSurplusInputCents,
    candleRange,
    setCandleRange,
    barRange,
    setBarRange,
    barMode,
    setBarMode,
    showAssetForm,
    setShowAssetForm,
    editingAssetId,
    setEditingAssetId,
    assetSymbol,
    setAssetSymbol,
    assetName,
    setAssetName,
    assetClass,
    setAssetClass,
    assetCurrency,
    setAssetCurrency,
    assetInPortfolio,
    setAssetInPortfolio,
    assetQuantity,
    setAssetQuantity,
    assetAvgCostCents,
    setAssetAvgCostCents,
    assetPriceCents,
    setAssetPriceCents,
    assetTargetWeightPct,
    setAssetTargetWeightPct,
    assetAlertLowCents,
    setAssetAlertLowCents,
    assetAlertHighCents,
    setAssetAlertHighCents,
    assetFixedIncome,
    setAssetFixedIncome,
    drawerThesisMd,
    setDrawerThesisMd,
    drawerAlertLowCents,
    setDrawerAlertLowCents,
    drawerAlertHighCents,
    setDrawerAlertHighCents,
    planMonth,
    setPlanMonth,
    planSalaryCents,
    setPlanSalaryCents,
    planPlannedSpendCents,
    setPlanPlannedSpendCents,
    planActualSpendCents,
    setPlanActualSpendCents,
    planPlannedInvestCents,
    setPlanPlannedInvestCents,
    planActualInvestedCents,
    setPlanActualInvestedCents,
    simMonthlySpendCents,
    setSimMonthlySpendCents,
    simMonthlyContribCents,
    setSimMonthlyContribCents,
    simRealReturnPct,
    setSimRealReturnPct,
    simSwrPct,
    setSimSwrPct,
    errorBanner,
    statusBanner,
    lastQuoteSource,
    allocation,
    snapshots,
    holdings,
    watchlist,
    assets,
    hasNoAssets,
    resolvedSelectedAsset,
    candleData,
    candleSource,
    isSelectedQuoteCached,
    fxUsdBrl,
    totalBrlCents,
    totalUsdCents,
    fiProgressPct,
    passiveCoveragePct,
    fiTargetBrlCents,
    coastFireBrlCents,
    durationLabel,
    waffleSlices,
    driftReport,
    monthlyBarData,
    latestMonthlyPlan,
    handleSelectAsset,
    handleOpenEditAsset,
    handleRefreshQuotes,
    handleSaveAsset,
    handlePromoteAsset,
    handleDeleteAsset,
    handleSaveThesisAndAlerts,
    handleSaveMonthlyPlan,
    handleCaptureSnapshot,
    handleRunSimulation,
    handleSaveRetirementConfig,
  };
}

export type FinanceData = ReturnType<typeof useFinanceData>;
