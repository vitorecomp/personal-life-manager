import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

export type StockCycleHeaderProps = Pick<
  StockCycleData,
  | 'isCombinedActive'
  | 'selectedAssets'
  | 'isFallbackSeed'
  | 'fxUsdBrl'
  | 'handleSwitchSingleMode'
  | 'handleActivateCombinedOption'
  | 'weightingMode'
  | 'setWeightingMode'
  | 'baseCurrency'
  | 'setBaseCurrency'
> & {
  isMasked: boolean;
  toggleMask: () => void;
};

/** Top command header: selection badges, mode/weighting/currency switches and the privacy mask. */
export function StockCycleHeader({
  isCombinedActive,
  selectedAssets,
  isFallbackSeed,
  fxUsdBrl,
  handleSwitchSingleMode,
  handleActivateCombinedOption,
  weightingMode,
  setWeightingMode,
  baseCurrency,
  setBaseCurrency,
  isMasked,
  toggleMask,
}: StockCycleHeaderProps) {
  return (
    <FuiPanel
      data-testid="stock-cycle-header"
      headerProps={{
        title: 'FINANCE // STOCK CYCLE & MULTI-ASSET CANDLESTICK SYNTHESIS',
        code: 'MOD_11B // CYCLE',
        accent: 'orange',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <FuiBadge tone={isCombinedActive ? 'orange' : 'cyan'}>
            {isCombinedActive
              ? `COMBINED CYCLE // ${selectedAssets.length} STOCKS`
              : `SINGLE STOCK // ${selectedAssets[0]?.symbol ?? 'NONE'}`}
          </FuiBadge>
          <FuiBadge tone={isFallbackSeed ? 'amber' : 'phosphor'}>
            {isFallbackSeed ? 'SEEDED ROSTER' : 'LIVE PORTFOLIO'}
          </FuiBadge>
          <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, borderRadius: '0px' }}>
            FX USD/BRL: {fxUsdBrl.toFixed(2)}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '6px',
            borderRadius: '0px',
          }}
        >
          {/* Mode Switcher */}
          <button
            type="button"
            data-testid="stock-cycle-mode-single"
            data-active={!isCombinedActive ? 'true' : 'false'}
            aria-pressed={!isCombinedActive}
            onClick={handleSwitchSingleMode}
            style={!isCombinedActive ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            SINGLE STOCK
          </button>
          <button
            type="button"
            data-testid="stock-cycle-mode-combined"
            data-active={isCombinedActive ? 'true' : 'false'}
            aria-pressed={isCombinedActive}
            onClick={handleActivateCombinedOption}
            style={isCombinedActive ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            COMBINED CYCLE
          </button>

          {/* Weighting Selector */}
          <button
            type="button"
            data-testid="stock-cycle-weight-portfolio"
            aria-pressed={weightingMode === 'PORTFOLIO_WEIGHTED'}
            onClick={() => setWeightingMode('PORTFOLIO_WEIGHTED')}
            style={
              weightingMode === 'PORTFOLIO_WEIGHTED'
                ? ACTIVE_CONTROL_BUTTON_STYLE
                : CONTROL_BUTTON_STYLE
            }
          >
            PORTFOLIO WEIGHTED
          </button>
          <button
            type="button"
            data-testid="stock-cycle-weight-equal"
            aria-pressed={weightingMode === 'EQUAL_WEIGHT'}
            onClick={() => setWeightingMode('EQUAL_WEIGHT')}
            style={
              weightingMode === 'EQUAL_WEIGHT'
                ? ACTIVE_CONTROL_BUTTON_STYLE
                : CONTROL_BUTTON_STYLE
            }
          >
            EQUAL WEIGHT
          </button>
          <button
            type="button"
            data-testid="stock-cycle-weight-index"
            aria-pressed={weightingMode === 'INDEX_100'}
            onClick={() => setWeightingMode('INDEX_100')}
            style={
              weightingMode === 'INDEX_100'
                ? ACTIVE_CONTROL_BUTTON_STYLE
                : CONTROL_BUTTON_STYLE
            }
          >
            INDEX 100
          </button>

          {/* Base Currency Toggle */}
          <button
            type="button"
            data-testid="stock-cycle-currency-brl"
            aria-pressed={baseCurrency === 'BRL'}
            onClick={() => setBaseCurrency('BRL')}
            style={
              baseCurrency === 'BRL' ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE
            }
          >
            BRL
          </button>
          <button
            type="button"
            data-testid="stock-cycle-currency-usd"
            aria-pressed={baseCurrency === 'USD'}
            onClick={() => setBaseCurrency('USD')}
            style={
              baseCurrency === 'USD' ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE
            }
          >
            USD
          </button>

          {/* Privacy Mask Toggle */}
          <button
            type="button"
            data-testid="finance-privacy-toggle"
            aria-pressed={isMasked}
            onClick={toggleMask}
            style={isMasked ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            {isMasked ? '👁️ MASKED' : '👁️ PRIVACY'}
          </button>
        </div>
      </div>
    </FuiPanel>
  );
}
