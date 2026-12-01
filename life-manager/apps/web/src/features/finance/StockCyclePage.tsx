import React from 'react';
import { FUI_TOKENS, usePrivacyMask } from '@hermes/ui';
import { ChartCredit } from './components/TradingChart';
import { FinanceEmptyState } from './components/FinanceEmptyState';
import { useStockCycleData } from './hooks/useStockCycleData';
import { StockCycleChartPanel } from './sections/stockCycle/StockCycleChartPanel';
import { StockCycleConstituentsTable } from './sections/stockCycle/StockCycleConstituentsTable';
import { StockCycleHeader } from './sections/stockCycle/StockCycleHeader';
import { StockCycleKpiStrip } from './sections/stockCycle/StockCycleKpiStrip';
import { StockRosterSidebar } from './sections/stockCycle/StockRosterSidebar';

export function StockCycleView() {
  const { isMasked, toggleMask } = usePrivacyMask();
  const data = useStockCycleData();

  return (
    <div
      data-testid="stock-cycle-page"
      data-fui="stock-cycle-view"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        fontFamily: FUI_TOKENS.fontMono,
        borderRadius: '0px',
        maxWidth: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        overflowX: 'hidden',
      }}
    >
      {/* Top Command Header */}
      <StockCycleHeader
        isCombinedActive={data.isCombinedActive}
        selectedAssets={data.selectedAssets}
        isEmpty={data.isEmpty}
        fxUsdBrl={data.fxUsdBrl}
        handleSwitchSingleMode={data.handleSwitchSingleMode}
        handleActivateCombinedOption={data.handleActivateCombinedOption}
        weightingMode={data.weightingMode}
        setWeightingMode={data.setWeightingMode}
        baseCurrency={data.baseCurrency}
        setBaseCurrency={data.setBaseCurrency}
        isMasked={isMasked}
        toggleMask={toggleMask}
      />

      {data.isEmpty ? (
        <FinanceEmptyState
          context="stock-cycle"
          message="The roster lists your holdings and watchlist. Import your transactions or add one to see real candles here."
        />
      ) : (
      /* Main 2-Column Layout: Left Stock Selector + Right Candlestick Graph */
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(270px, 340px) minmax(0, 1fr)',
          gap: '16px',
          alignItems: 'start',
          minWidth: 0,
          maxWidth: '100%',
          borderRadius: '0px',
        }}
      >
        {/* Left Column — User's Stock Selector */}
        <StockRosterSidebar
          assets={data.assets}
          isCombinedActive={data.isCombinedActive}
          handleActivateCombinedOption={data.handleActivateCombinedOption}
          selectedAssets={data.selectedAssets}
          handleCombineAllStocks={data.handleCombineAllStocks}
          handleCombineHoldingsOnly={data.handleCombineHoldingsOnly}
          filterQuery={data.filterQuery}
          setFilterQuery={data.setFilterQuery}
          filteredAssets={data.filteredAssets}
          fxUsdBrl={data.fxUsdBrl}
          handleToggleStockInCombination={data.handleToggleStockInCombination}
          handleSelectSingleStock={data.handleSelectSingleStock}
        />

        {/* Right Column — Candlestick Graph & Telemetry */}
        <section
          data-testid="stock-cycle-chart-panel"
          aria-label="Stock Cycle Candlestick Graph and Telemetry"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            minWidth: 0,
            borderRadius: '0px',
          }}
        >
          {/* KPI Summary Strip */}
          <StockCycleKpiStrip
            metrics={data.metrics}
            candleRange={data.candleRange}
            weightingMode={data.weightingMode}
          />

          {/* Primary Candlestick Chart Panel */}
          <StockCycleChartPanel
            metrics={data.metrics}
            candleRange={data.candleRange}
            setCandleRange={data.setCandleRange}
            bars={data.bars}
            markers={data.markers}
            showVolume={data.showVolume}
            setShowVolume={data.setShowVolume}
            smaPeriods={data.smaPeriods}
            toggleSma={data.toggleSma}
            valueKind={data.valueKind}
            intraday={data.intraday}
            candleSource={data.candleSource}
            historyPending={data.historyPending}
            isLoadingCandles={data.isLoadingCandles}
            candlesFailed={data.candlesFailed}
            missingSymbols={data.missingSymbols}
            marketDataDisabled={data.marketDataDisabled}
            isMasked={isMasked}
          />

          {/* Selected Constituents Breakdown Table */}
          <StockCycleConstituentsTable
            selectedAssets={data.selectedAssets}
            baseCurrency={data.baseCurrency}
            fxUsdBrl={data.fxUsdBrl}
            weightingMode={data.weightingMode}
            handleSelectSingleStock={data.handleSelectSingleStock}
          />
        </section>
      </div>
      )}

      <ChartCredit />
    </div>
  );
}

export const StockCyclePage = StockCycleView;
export default StockCycleView;
