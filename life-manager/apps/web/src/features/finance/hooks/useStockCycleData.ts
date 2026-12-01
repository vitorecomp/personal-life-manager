import { useEffect, useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import {
  combineMarketSeries,
  fetchFinanceAllocation,
  fetchFinanceAssets,
  fetchMarketCandles,
  safeFiniteNumber,
  snapEventsToBars,
  type AssetCurrency,
  type MarketCandlesResponse,
  type MarketRangeKey,
  type StockCycleSelectionMode,
  type StockCycleWeightingMode,
} from '../api';
import { FINANCE_KEYS } from '../financeQueries';

/** `?symbol=PETR4` on `/finance/stock-cycle` preselects that stock (links from the Portfolio view). */
function readInitialSymbol(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const symbol = new URLSearchParams(window.location.search).get('symbol');
    return symbol ? symbol.trim().toUpperCase() : null;
  } catch {
    return null;
  }
}

/**
 * State, queries and selection handlers of the Stock Cycle view (`/finance/stock-cycle`):
 * the selected stocks (single or combined), weighting, base currency, range, SMA / volume
 * toggles and the roster filter, plus the series built from real candles
 * (`/api/finance/market/candles`). No assets means an empty roster (no sample data).
 */
/** A market asset whose history the server has not fetched yet (it fetches new symbols at once). */
function isHistoryPending(series: MarketCandlesResponse | undefined): boolean {
  return series?.source === 'pending';
}

export function useStockCycleData() {
  const [selectionMode, setSelectionMode] = useState<StockCycleSelectionMode>('SINGLE');
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(() => {
    const initial = readInitialSymbol();
    return initial ? [initial] : [];
  });
  const [weightingMode, setWeightingMode] =
    useState<StockCycleWeightingMode>('PORTFOLIO_WEIGHTED');
  const [baseCurrency, setBaseCurrency] = useState<AssetCurrency>('BRL');
  const [candleRange, setCandleRange] = useState<MarketRangeKey>('1Y');
  const [filterQuery, setFilterQuery] = useState<string>('');
  const [showVolume, setShowVolume] = useState<boolean>(true);
  const [smaPeriods, setSmaPeriods] = useState<number[]>([]);

  const assetsQuery = useQuery({
    queryKey: FINANCE_KEYS.assets,
    queryFn: () => fetchFinanceAssets(),
  });

  const allocationQuery = useQuery({
    queryKey: [...FINANCE_KEYS.allocation, baseCurrency],
    queryFn: () => fetchFinanceAllocation(baseCurrency),
  });

  const assets = useMemo(() => assetsQuery.data ?? [], [assetsQuery.data]);
  const isEmpty = !assetsQuery.isPending && assets.length === 0;
  const isLoadingAssets = assetsQuery.isPending;

  const fxUsdBrl = useMemo(
    () => Math.max(0.01, safeFiniteNumber(allocationQuery.data?.fx_usd_brl, 5.0)),
    [allocationQuery.data?.fx_usd_brl],
  );

  // Keep the selection valid; default to the first holding (else the first asset).
  useEffect(() => {
    if (assets.length === 0) return;
    setSelectedSymbols((prev) => {
      const valid = prev.filter((sym) => assets.some((a) => a.symbol === sym));
      if (valid.length > 0) return valid.length === prev.length ? prev : valid;
      const first = assets.find((a) => a.in_portfolio) ?? assets[0]!;
      return [first.symbol];
    });
  }, [assets]);

  const filteredAssets = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return assets;
    return assets.filter(
      (a) =>
        a.symbol.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        a.asset_class.toLowerCase().includes(q),
    );
  }, [assets, filterQuery]);

  const selectedAssets = useMemo(() => {
    const matched = assets.filter((a) => selectedSymbols.includes(a.symbol));
    if (matched.length > 0) {
      return selectionMode === 'SINGLE' ? [matched[0]!] : matched;
    }
    return assets[0] ? [assets[0]] : [];
  }, [assets, selectedSymbols, selectionMode]);

  const CANDLES_PENDING_POLL_MS = 5_000;
  const candleQueries = useQueries({
    queries: selectedAssets.map((asset) => ({
      queryKey: [...FINANCE_KEYS.marketCandles, asset.symbol, candleRange],
      queryFn: () => fetchMarketCandles(asset.symbol, candleRange, asset.currency),
      // A just-added asset has no stored history yet; the server is fetching it. The
      // `portfolio_updated` event normally refetches first; this is the fallback.
      refetchInterval: (query: { state: { data?: MarketCandlesResponse } }) =>
        isHistoryPending(query.state.data) ? CANDLES_PENDING_POLL_MS : false,
    })),
  });

  const seriesBySymbol = useMemo(() => {
    const map: Record<string, MarketCandlesResponse | undefined> = {};
    selectedAssets.forEach((asset, idx) => {
      map[asset.symbol] = candleQueries[idx]?.data;
    });
    return map;
  }, [selectedAssets, candleQueries]);

  const isLoadingCandles = candleQueries.some((q) => q.isPending);
  const candlesFailed = candleQueries.some((q) => q.isError);
  const marketDataDisabled = candleQueries.some((q) => q.data?.disabled);

  const combined = useMemo(
    () =>
      combineMarketSeries({
        selectedAssets,
        seriesBySymbol,
        baseCurrency,
        fxUsdBrl,
        weightingMode,
      }),
    [selectedAssets, seriesBySymbol, baseCurrency, fxUsdBrl, weightingMode],
  );

  const markers = useMemo(
    () => snapEventsToBars(combined.events, combined.bars.map((b) => b.time)),
    [combined.events, combined.bars],
  );

  const toggleSma = (period: number) => {
    setSmaPeriods((prev) =>
      prev.includes(period) ? prev.filter((p) => p !== period) : [...prev, period].sort((a, b) => a - b),
    );
  };

  const handleSelectSingleStock = (symbol: string) => {
    setSelectionMode('SINGLE');
    setSelectedSymbols([symbol]);
  };

  const handleToggleStockInCombination = (symbol: string) => {
    setSelectedSymbols((prev) => {
      const exists = prev.includes(symbol);
      if (!exists) {
        const next = [...prev, symbol];
        if (next.length >= 2) {
          setSelectionMode('COMBINED');
        }
        return next;
      }
      if (prev.length <= 1) {
        setSelectionMode('COMBINED');
        return prev;
      }
      const next = prev.filter((s) => s !== symbol);
      setSelectionMode(next.length === 1 ? 'SINGLE' : 'COMBINED');
      return next;
    });
  };

  const handleActivateCombinedOption = () => {
    setSelectionMode('COMBINED');
    setSelectedSymbols((prev) => {
      const valid = prev.filter((sym) => assets.some((a) => a.symbol === sym));
      if (valid.length >= 2) return valid;
      return assets.map((a) => a.symbol);
    });
  };

  const handleCombineAllStocks = () => {
    setSelectionMode('COMBINED');
    setSelectedSymbols(assets.map((a) => a.symbol));
  };

  const handleCombineHoldingsOnly = () => {
    const holdings = assets.filter((a) => a.in_portfolio);
    const target = holdings.length >= 2 ? holdings : assets;
    setSelectionMode(target.length >= 2 ? 'COMBINED' : 'SINGLE');
    setSelectedSymbols(target.map((a) => a.symbol));
  };

  const handleSwitchSingleMode = () => {
    setSelectionMode('SINGLE');
    setSelectedSymbols((prev) => {
      const first = prev.find((sym) => assets.some((a) => a.symbol === sym));
      const fallback = first ?? assets[0]?.symbol;
      return fallback ? [fallback] : [];
    });
  };

  const isCombinedActive = selectionMode === 'COMBINED' || selectedAssets.length > 1;

  return {
    weightingMode,
    setWeightingMode,
    baseCurrency,
    setBaseCurrency,
    candleRange,
    setCandleRange,
    filterQuery,
    setFilterQuery,
    showVolume,
    setShowVolume,
    smaPeriods,
    toggleSma,
    assets,
    isEmpty,
    isLoadingAssets,
    fxUsdBrl,
    filteredAssets,
    selectedAssets,
    bars: combined.bars,
    markers,
    metrics: combined.metrics,
    missingSymbols: combined.missingSymbols,
    valueKind: combined.valueKind,
    intraday: combined.intraday,
    candleSource: combined.source,
    historyPending: selectedAssets.some((asset) => isHistoryPending(seriesBySymbol[asset.symbol])),
    isLoadingCandles,
    candlesFailed,
    marketDataDisabled,
    handleSelectSingleStock,
    handleToggleStockInCombination,
    handleActivateCombinedOption,
    handleCombineAllStocks,
    handleCombineHoldingsOnly,
    handleSwitchSingleMode,
    isCombinedActive,
  };
}

export type StockCycleData = ReturnType<typeof useStockCycleData>;
