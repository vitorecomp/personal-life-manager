import React from 'react';
import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { PortfolioAsset } from '../../api';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';
import { StockRosterRow } from './StockRosterRow';

export type StockRosterSidebarProps = Pick<
  StockCycleData,
  | 'assets'
  | 'isCombinedActive'
  | 'handleActivateCombinedOption'
  | 'selectedAssets'
  | 'handleCombineAllStocks'
  | 'handleCombineHoldingsOnly'
  | 'filterQuery'
  | 'setFilterQuery'
  | 'filteredAssets'
  | 'fxUsdBrl'
  | 'handleToggleStockInCombination'
  | 'handleSelectSingleStock'
>;

/** Left column: the user's stock roster with the combine option, quick controls and filter. */
export function StockRosterSidebar({
  assets,
  isCombinedActive,
  handleActivateCombinedOption,
  selectedAssets,
  handleCombineAllStocks,
  handleCombineHoldingsOnly,
  filterQuery,
  setFilterQuery,
  filteredAssets,
  fxUsdBrl,
  handleToggleStockInCombination,
  handleSelectSingleStock,
}: StockRosterSidebarProps) {
  return (
    <aside
      data-testid="stock-cycle-sidebar"
      aria-label="User Stocks Selector"
      style={{
        minWidth: 0,
        borderRadius: '0px',
      }}
    >
      <FuiPanel
        headerProps={{
          title: 'STOCK ROSTER // LEFT SELECTOR',
          code: `${assets.length} TICKERS`,
          accent: 'cyan',
        }}
      >
        <div
          data-testid="stock-cycle-stock-list"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            borderRadius: '0px',
          }}
        >
          {/* Prominent Combination Option Button */}
          <button
            type="button"
            data-testid="stock-cycle-combine-option"
            data-active={isCombinedActive ? 'true' : 'false'}
            aria-pressed={isCombinedActive}
            onClick={handleActivateCombinedOption}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              width: '100%',
              padding: '10px',
              textAlign: 'left',
              backgroundColor: isCombinedActive
                ? FUI_TOKENS.bgPanel
                : FUI_TOKENS.bgCarbon,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${
                isCombinedActive ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
              }`,
              borderLeft: `4px solid ${
                isCombinedActive ? FUI_TOKENS.accentOrange : FUI_TOKENS.accentCyan
              }`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              cursor: 'pointer',
              borderRadius: '0px',
              boxSizing: 'border-box',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '6px',
                width: '100%',
                fontSize: '12px',
                fontWeight: 700,
                color: isCombinedActive ? FUI_TOKENS.accentOrange : FUI_TOKENS.inkStark,
                borderRadius: '0px',
              }}
            >
              <span style={{ fontSize: '12px', borderRadius: '0px' }}>
                [⊕ COMBINED STOCK CYCLE]
              </span>
              <span style={{ fontSize: '12px', borderRadius: '0px' }}>
                [{selectedAssets.length}/{assets.length} ACTIVE]
              </span>
            </div>
            <div
              style={{
                fontSize: '12px',
                color: FUI_TOKENS.inkMuted,
                borderRadius: '0px',
              }}
            >
              Combine selected stocks into a unified OHLCV candlestick cycle
            </div>
          </button>

          {/* Quick Multi-Select Controls */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '6px',
              borderRadius: '0px',
            }}
          >
            <button
              type="button"
              data-testid="stock-cycle-combine-all-btn"
              onClick={handleCombineAllStocks}
              style={CONTROL_BUTTON_STYLE}
            >
              COMBINE ALL ({assets.length})
            </button>
            <button
              type="button"
              data-testid="stock-cycle-combine-holdings-btn"
              onClick={handleCombineHoldingsOnly}
              style={CONTROL_BUTTON_STYLE}
            >
              HOLDINGS ONLY
            </button>
          </div>

          {/* Ticker Search Input */}
          <input
            type="text"
            data-testid="stock-cycle-filter-input"
            aria-label="Filter stocks by ticker or name"
            placeholder="FILTER TICKER // PETR4, WEGE3, VOO..."
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            style={{
              width: '100%',
              padding: '6px 8px',
              minHeight: '32px',
              backgroundColor: FUI_TOKENS.bgCarbon,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
              boxSizing: 'border-box',
            }}
          />

          {/* Individual Stock Rows */}
          <div
            role="list"
            data-testid="stock-cycle-list"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              borderRadius: '0px',
            }}
          >
            {filteredAssets.map((asset: PortfolioAsset) => (
              <StockRosterRow
                key={asset.id || asset.symbol}
                asset={asset}
                selectedAssets={selectedAssets}
                fxUsdBrl={fxUsdBrl}
                isCombinedActive={isCombinedActive}
                handleToggleStockInCombination={handleToggleStockInCombination}
                handleSelectSingleStock={handleSelectSingleStock}
              />
            ))}
          </div>
        </div>
      </FuiPanel>
    </aside>
  );
}
