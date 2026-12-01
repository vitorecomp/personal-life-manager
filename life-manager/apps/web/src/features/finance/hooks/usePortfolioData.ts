import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePrivacyMask, type WaffleSliceInput } from '@hermes/ui';
import {
  BENCHMARK_KEYS,
  deleteImportBatch,
  deleteTransaction,
  fetchAllocationHistory,
  fetchFinanceAssets,
  fetchImportBatches,
  fetchPortfolioHistory,
  fetchPortfolioPositions,
  fetchTransactions,
  linePointsToUnits,
  periodReturnPct,
  refreshFinanceQuotes,
  refreshMarketData,
  shapeAllocationDrift,
  sortPositions,
  sortTransactionsDesc,
  valueCandlesToUnits,
  type AllocationGrouping,
  type AssetCurrency,
  type BenchmarkKey,
  type PortfolioRangeKey,
  type PortfolioTransaction,
  type PositionSortKey,
  type SortDirection,
} from '../api';
import { FINANCE_KEYS, invalidateLedgerQueries, invalidateMarketQueries } from '../financeQueries';

/** Which inline panel of the Transactions section is open. */
export type LedgerPanel =
  | { kind: 'add' }
  | { kind: 'edit'; transaction: PortfolioTransaction }
  | { kind: 'import'; source: 'b3' | 'template' }
  | null;

const STRING_SORT_KEYS: PositionSortKey[] = ['symbol', 'asset_class'];

/**
 * State, queries and derived data of the Portfolio view (`/finance/portfolio`): range and base
 * currency, value candles + invested line, TWR vs benchmarks, positions P&L (sortable, open and
 * closed), allocation drift and the ledger (transactions, imports, undo).
 */
export function usePortfolioData() {
  const queryClient = useQueryClient();
  const { isMasked, toggleMask } = usePrivacyMask();

  const [range, setRange] = useState<PortfolioRangeKey>('1Y');
  const [currency, setCurrency] = useState<AssetCurrency>('BRL');
  const [allocationBy, setAllocationBy] = useState<AllocationGrouping>('class');
  const [benchmarksOn, setBenchmarksOn] = useState<Record<BenchmarkKey, boolean>>({
    ibov: true,
    sp500: true,
    cdi: true,
    ipca: true,
  });
  const [sortKey, setSortKey] = useState<PositionSortKey>('market_value_base_cents');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [showClosed, setShowClosed] = useState<boolean>(true);
  const [txAssetFilter, setTxAssetFilter] = useState<string>('');
  const [ledgerPanel, setLedgerPanel] = useState<LedgerPanel>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  /** Learned from the last refresh (503 `market_data_disabled`); the GETs carry no such flag. */
  const [refreshSaysDisabled, setRefreshSaysDisabled] = useState<boolean>(false);

  const assetsQuery = useQuery({ queryKey: FINANCE_KEYS.assets, queryFn: () => fetchFinanceAssets() });
  const assets = useMemo(() => assetsQuery.data ?? [], [assetsQuery.data]);

  const positionsQuery = useQuery({
    queryKey: [...FINANCE_KEYS.positions, currency],
    queryFn: () => fetchPortfolioPositions(currency),
  });
  const historyQuery = useQuery({
    queryKey: [...FINANCE_KEYS.history, range, currency],
    queryFn: () => fetchPortfolioHistory(range, currency),
  });
  const allocationHistoryQuery = useQuery({
    queryKey: [...FINANCE_KEYS.allocationHistory, range, currency, allocationBy],
    queryFn: () => fetchAllocationHistory(range, currency, allocationBy),
  });
  const transactionsQuery = useQuery({
    queryKey: [...FINANCE_KEYS.transactions, txAssetFilter],
    queryFn: () => fetchTransactions(txAssetFilter ? { asset_id: txAssetFilter } : {}),
  });
  const importsQuery = useQuery({ queryKey: FINANCE_KEYS.imports, queryFn: () => fetchImportBatches() });

  const isEmpty = !assetsQuery.isPending && assets.length === 0;

  // Positions P&L
  const positions = positionsQuery.data?.positions ?? [];
  const sortedPositions = useMemo(() => {
    const visible = showClosed ? positions : positions.filter((p) => !p.closed);
    return sortPositions(visible, sortKey, sortDir);
  }, [positions, showClosed, sortKey, sortDir]);
  const closedCount = positions.filter((p) => p.closed).length;
  const handleSort = (key: PositionSortKey) => {
    if (key === sortKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(key);
    setSortDir(STRING_SORT_KEYS.includes(key) ? 'asc' : 'desc');
  };

  // Value candles + invested line (cents → units for the chart)
  const history = historyQuery.data ?? null;
  const marketDataDisabled = refreshSaysDisabled || Boolean(history?.disabled);
  const valueCandles = useMemo(() => valueCandlesToUnits(history?.candles ?? []), [history]);
  const investedLine = useMemo(() => linePointsToUnits(history?.invested ?? []), [history]);
  const lastValue = valueCandles[valueCandles.length - 1]?.close ?? null;
  const lastInvested = investedLine[investedLine.length - 1]?.value ?? null;

  // TWR vs benchmarks (index points, never masked)
  const twr = history?.twr ?? [];
  const benchmarkReturns = useMemo(() => {
    const out: Record<BenchmarkKey | 'twr', number | null> = {
      twr: periodReturnPct(twr),
      ibov: null,
      sp500: null,
      cdi: null,
      ipca: null,
    };
    for (const key of BENCHMARK_KEYS) out[key] = periodReturnPct(history?.benchmarks[key] ?? []);
    return out;
  }, [history, twr]);
  const toggleBenchmark = (key: BenchmarkKey) => setBenchmarksOn((prev) => ({ ...prev, [key]: !prev[key] }));

  // Allocation drift
  const allocationView = useMemo(
    () =>
      allocationHistoryQuery.data ? shapeAllocationDrift(allocationHistoryQuery.data, allocationBy) : null,
    [allocationHistoryQuery.data, allocationBy],
  );
  const waffleItems = useMemo<WaffleSliceInput[]>(
    () =>
      (allocationView?.rows ?? [])
        .filter((r) => r.currentPct > 0)
        .map((r) => ({
          id: r.key,
          label: r.label,
          weightPct: r.currentPct,
          color: r.color,
          ...(r.targetPct !== null ? { targetWeightPct: r.targetPct } : {}),
        })),
    [allocationView],
  );

  // Ledger
  const transactions = useMemo(() => {
    const list = transactionsQuery.data ?? [];
    // Fill symbols the backend left out from the assets list.
    const withSymbols = list.map((t) =>
      t.symbol && t.symbol !== '—' ? t : { ...t, symbol: assets.find((a) => a.id === t.asset_id)?.symbol ?? t.symbol },
    );
    return sortTransactionsDesc(withSymbols);
  }, [transactionsQuery.data, assets]);
  const importBatches = importsQuery.data ?? [];

  // Market data first (prices, candles, FX, benchmark rates); when the server has it disabled, the
  // existing quotes refresh (legacy QUOTE_API_URL path) still updates prices and FX.
  const refreshMutation = useMutation({
    mutationFn: async () => {
      const market = await refreshMarketData();
      if (!market.disabled) return { market, legacy: null };
      return { market, legacy: await refreshFinanceQuotes() };
    },
    onSuccess: ({ market, legacy }) => {
      setErrorBanner(null);
      setRefreshSaysDisabled(market.disabled);
      if (legacy) {
        setStatusBanner(
          `QUOTES & FX REFRESHED (${legacy.refreshed_count} ASSETS // USD/BRL ${legacy.fx_usd_brl} // ${String(legacy.fx_source || 'cached').toUpperCase()})`,
        );
      } else {
        const failed = market.failed.length > 0 ? ` // FAILED: ${market.failed.map((f) => f.symbol).join(', ')}` : '';
        setStatusBanner(`MARKET DATA REFRESHED (${market.refreshed} SYMBOLS${failed})`);
      }
      invalidateMarketQueries(queryClient);
    },
  });

  const deleteTransactionMutation = useMutation({
    mutationFn: (id: string) => deleteTransaction(id),
    onSuccess: () => {
      setErrorBanner(null);
      setStatusBanner('TRANSACTION DELETED // HOLDINGS RECOMPUTED');
      invalidateLedgerQueries(queryClient);
    },
  });

  const undoImportMutation = useMutation({
    mutationFn: (batchId: string) => deleteImportBatch(batchId),
    onSuccess: (res) => {
      setErrorBanner(null);
      const assetsNote = res.deleted_assets > 0 ? ` AND ${res.deleted_assets} ASSETS IT CREATED` : '';
      setStatusBanner(`IMPORT UNDONE // ${res.deleted} TRANSACTIONS${assetsNote} REMOVED`);
      invalidateLedgerQueries(queryClient);
    },
  });

  const handleRefresh = async () => {
    try {
      await refreshMutation.mutateAsync();
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to refresh quotes.'));
    }
  };

  const handleDeleteTransaction = async (id: string) => {
    try {
      await deleteTransactionMutation.mutateAsync(id);
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to delete the transaction.'));
    }
  };

  const handleUndoImport = async (batchId: string) => {
    try {
      await undoImportMutation.mutateAsync(batchId);
    } catch (err: any) {
      setErrorBanner(String(err?.message || 'Failed to undo the import.'));
    }
  };

  const handleLedgerDone = (message: string) => {
    setErrorBanner(null);
    setStatusBanner(message);
    setLedgerPanel(null);
  };

  return {
    isMasked,
    toggleMask,
    range,
    setRange,
    currency,
    setCurrency,
    assets,
    isEmpty,
    isLoading: assetsQuery.isPending,
    statusBanner,
    errorBanner,
    isRefreshing: refreshMutation.isPending,
    handleRefresh,
    // value history
    history,
    marketDataDisabled,
    historyLoading: historyQuery.isPending,
    historyFailed: historyQuery.isError,
    valueCandles,
    investedLine,
    lastValue,
    lastInvested,
    // benchmarks
    twr,
    benchmarksOn,
    toggleBenchmark,
    benchmarkReturns,
    // positions
    positionsResponse: positionsQuery.data ?? null,
    positionsLoading: positionsQuery.isPending,
    positionsFailed: positionsQuery.isError,
    sortedPositions,
    closedCount,
    sortKey,
    sortDir,
    handleSort,
    showClosed,
    setShowClosed,
    // allocation
    allocationBy,
    setAllocationBy,
    allocationView,
    allocationLoading: allocationHistoryQuery.isPending,
    waffleItems,
    // ledger
    transactions,
    transactionsLoading: transactionsQuery.isPending,
    txAssetFilter,
    setTxAssetFilter,
    ledgerPanel,
    setLedgerPanel,
    handleLedgerDone,
    handleDeleteTransaction,
    importBatches,
    handleUndoImport,
  };
}

export type PortfolioData = ReturnType<typeof usePortfolioData>;
