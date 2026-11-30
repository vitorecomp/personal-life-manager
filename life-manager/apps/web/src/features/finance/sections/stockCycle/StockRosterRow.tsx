import React from 'react';
import { FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import { ASSET_CLASS_LABELS, computeHoldingMetrics, type PortfolioAsset } from '../../api';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { formatAssetMoney } from '../../stockCycleModel';

export type StockRosterRowProps = Pick<
  StockCycleData,
  | 'selectedAssets'
  | 'fxUsdBrl'
  | 'isCombinedActive'
  | 'handleToggleStockInCombination'
  | 'handleSelectSingleStock'
> & {
  asset: PortfolioAsset;
};

/** One ticker of the roster: combine checkbox, single-stock select, price and P&L. */
export function StockRosterRow({
  asset,
  selectedAssets,
  fxUsdBrl,
  isCombinedActive,
  handleToggleStockInCombination,
  handleSelectSingleStock,
}: StockRosterRowProps) {
  const isSelected = selectedAssets.some((a) => a.symbol === asset.symbol);
  const holding = computeHoldingMetrics(asset, fxUsdBrl);
  const pnlPositive = holding.unrealizedPnlPct >= 0;

  return (
    <div
      role="listitem"
      data-testid={`stock-cycle-item-${asset.symbol}`}
      data-symbol={asset.symbol}
      data-selected={isSelected ? 'true' : 'false'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px',
        backgroundColor: isSelected
          ? FUI_TOKENS.bgPanel
          : FUI_TOKENS.bgCarbon,
        border: `1px solid ${
          isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
        }`,
        borderLeft: `3px solid ${
          isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
        }`,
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
          borderRadius: '0px',
        }}
      >
        {/* Multi-select Checkbox Button */}
        <button
          type="button"
          data-testid={`stock-cycle-check-${asset.symbol}`}
          aria-label={`Toggle ${asset.symbol} in combined stock cycle`}
          aria-pressed={isSelected}
          onClick={() => handleToggleStockInCombination(asset.symbol)}
          style={{
            padding: '4px 8px',
            minHeight: '28px',
            backgroundColor: isSelected
              ? FUI_TOKENS.accentOrange
              : FUI_TOKENS.bgPanel,
            color: isSelected ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
            border: `1px solid ${
              isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
            }`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          {isSelected ? '[✓]' : '[ ]'}
        </button>

        {/* Primary Single-Stock Select Button */}
        <button
          type="button"
          data-testid={`stock-cycle-select-${asset.symbol}`}
          aria-label={`Show ${asset.symbol} candlestick graph`}
          aria-pressed={
            !isCombinedActive && selectedAssets[0]?.symbol === asset.symbol
          }
          onClick={() => handleSelectSingleStock(asset.symbol)}
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px',
            padding: '4px 8px',
            minHeight: '28px',
            textAlign: 'left',
            backgroundColor: FUI_TOKENS.bgPanel,
            color: FUI_TOKENS.inkStark,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          <span style={{ fontSize: '12px', borderRadius: '0px' }}>
            {asset.symbol}
          </span>
          <span
            style={{
              fontSize: '12px',
              fontWeight: 500,
              color: FUI_TOKENS.inkMuted,
              borderRadius: '0px',
            }}
          >
            {asset.currency}
          </span>
        </button>

        {/* Multi-select Toggle Button Alias */}
        <button
          type="button"
          data-testid={`stock-cycle-toggle-${asset.symbol}`}
          aria-label={`Combine ${asset.symbol}`}
          aria-pressed={isSelected}
          onClick={() => handleToggleStockInCombination(asset.symbol)}
          style={{
            padding: '4px 8px',
            minHeight: '28px',
            backgroundColor: isSelected
              ? FUI_TOKENS.bgPanel
              : FUI_TOKENS.bgCarbon,
            color: isSelected
              ? FUI_TOKENS.accentOrange
              : FUI_TOKENS.inkMuted,
            border: `1px solid ${
              isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
            }`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          {isSelected ? '+ON' : '+ADD'}
        </button>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          fontSize: '12px',
          color: FUI_TOKENS.inkMuted,
          borderRadius: '0px',
        }}
      >
        <span
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          {asset.name} · {ASSET_CLASS_LABELS[asset.asset_class] ?? asset.asset_class}
        </span>
        <span
          style={{
            fontSize: '12px',
            color: FUI_TOKENS.inkStark,
            fontVariantNumeric: 'tabular-nums',
            borderRadius: '0px',
          }}
        >
          <PrivacyValue
            kind="currency"
            currency={asset.currency}
            value={formatAssetMoney(asset.current_price_cents, asset.currency)}
          />
        </span>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          fontSize: '12px',
          borderRadius: '0px',
        }}
      >
        <span style={{ color: FUI_TOKENS.inkMuted, fontSize: '12px', borderRadius: '0px' }}>
          QTY: {asset.quantity} {asset.in_portfolio ? '// HOLDING' : '// WATCHLIST'}
        </span>
        <span
          style={{
            fontSize: '12px',
            fontWeight: 700,
            color: pnlPositive
              ? FUI_TOKENS.accentPhosphor
              : FUI_TOKENS.accentVermilion,
            fontVariantNumeric: 'tabular-nums',
            borderRadius: '0px',
          }}
        >
          {pnlPositive ? '+' : ''}
          {holding.unrealizedPnlPct.toFixed(2)}%
        </span>
      </div>
    </div>
  );
}
