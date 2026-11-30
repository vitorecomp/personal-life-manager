import { useEffect, useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { UUID_RE } from '../../../shared/api/http';
import {
  computeCombinedCandles,
  fetchAssetCandles,
  fetchFinanceAllocation,
  fetchFinanceAssets,
  resolveStockCycleAssets,
  safeFiniteNumber,
  type AssetCurrency,
  type CandleRangeKey,
  type CandlestickBarDto,
  type StockCycleSelectionMode,
  type StockCycleWeightingMode,
} from '../api';

/**
 * State, queries and selection handlers of the Stock Cycle view (`/finance/stock-cycle`):
 * the selected stocks (single or combined), weighting, base currency, candle range and the
 * roster filter, plus the combined candlestick series derived from them.
 */
export function useStockCycleData() {
  const [selectionMode, setSelectionMode] = useState<StockCycleSelectionMode>('SINGLE');
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>([]);
  const [weightingMode, setWeightingMode] =
    useState<StockCycleWeightingMode>('PORTFOLIO_WEIGHTED');
  const [baseCurrency, setBaseCurrency] = useState<AssetCurrency>('BRL');
  const [candleRange, setCandleRange] = useState<CandleRangeKey>('1M');
  const [filterQuery, setFilterQuery] = useState<string>('');

  const assetsQuery = useQuery({
    queryKey: ['finance-assets'],
    queryFn: () => fetchFinanceAssets(),
  });

  const allocationQuery = useQuery({
    queryKey: ['finance-allocation', baseCurrency],
    queryFn: () => fetchFinanceAllocation(baseCurrency),
  });

  const { assets, isFallbackSeed } = useMemo(
    () => resolveStockCycleAssets(assetsQuery.data),
    [assetsQuery.data],
  );

  const fxUsdBrl = useMemo(
    () => Math.max(0.01, safeFiniteNumber(allocationQuery.data?.fx_usd_brl, 5.0)),
    [allocationQuery.data?.fx_usd_brl],
  );

  // Ensure at least the first available stock is selected by default
  useEffect(() => {
    if (assets.length === 0) return;
    setSelectedSymbols((prev) => {
      const valid = prev.filter((sym) => assets.some((a) => a.symbol === sym));
      if (valid.length > 0) return valid;
      return [assets[0]!.symbol];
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

  const candleQueries = useQueries({
    queries: selectedAssets.map((asset) => {
      const hasUuid = UUID_RE.test(asset.id);
      return {
        queryKey: ['finance-candles', asset.id, candleRange, asset.symbol],
        queryFn: () => fetchAssetCandles(asset.id, candleRange, asset.symbol),
        enabled: hasUuid,
      };
    }),
  });

  const candlesBySymbol = useMemo(() => {
    const map: Record<string, CandlestickBarDto[]> = {};
    selectedAssets.forEach((asset, idx) => {
      const data = candleQueries[idx]?.data;
      if (data && Array.isArray(data.candles) && data.candles.length > 0) {
        map[asset.symbol] = data.candles;
      }
    });
    return map;
  }, [selectedAssets, candleQueries]);

  const { chartData, metrics } = useMemo(
    () =>
      computeCombinedCandles({
        selectedAssets,
        candlesBySymbol,
        rangeKey: candleRange,
        baseCurrency,
        fxUsdBrl,
        weightingMode,
      }),
    [selectedAssets, candlesBySymbol, candleRange, baseCurrency, fxUsdBrl, weightingMode],
  );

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
      if (next.length === 1) {
        setSelectionMode('SINGLE');
      } else {
        setSelectionMode('COMBINED');
      }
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
      return [first ?? assets[0]?.symbol ?? 'PETR4'];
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
    assets,
    isFallbackSeed,
    fxUsdBrl,
    filteredAssets,
    selectedAssets,
    chartData,
    metrics,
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
