import { FuiBadge, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import {
  ASSET_CLASS_LABELS,
  computeHoldingMetrics,
  formatQuoteSourceBadge,
  safeFiniteNumber,
} from '../api';
import { BUTTON_STYLE, formatNativeAssetCurrency } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type HoldingsTableSectionProps = Pick<
  FinanceData,
  | 'holdings'
  | 'resolvedSelectedAsset'
  | 'fxUsdBrl'
  | 'handleSelectAsset'
  | 'handleOpenEditAsset'
  | 'handleDeleteAsset'
>;

/** Active holdings table (`in_portfolio = true`), multi-market BRL + USD. */
export function HoldingsTableSection({
  holdings,
  resolvedSelectedAsset,
  fxUsdBrl,
  handleSelectAsset,
  handleOpenEditAsset,
  handleDeleteAsset,
}: HoldingsTableSectionProps) {
  return (
    <div
      data-testid="holdings-table-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '0px' }}>
        <strong style={{ fontSize: '12px', color: FUI_TOKENS.inkStark }}>
          ACTIVE HOLDINGS // MULTI-MARKET BRL + USD ({holdings.length})
        </strong>
        <FuiBadge tone="amber">CACHED / LIVE QUOTES</FuiBadge>
      </div>

      {holdings.length === 0 ? (
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, padding: '8px 0', borderRadius: '0px' }}>
          [NO ACTIVE HOLDINGS — ADD BRL OR USD ASSETS ABOVE]
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderRadius: '0px' }}>
          {holdings.map((asset) => {
            const metrics = computeHoldingMetrics(asset, fxUsdBrl);
            const isSelected = resolvedSelectedAsset?.id === asset.id;
            const quoteBadge = formatQuoteSourceBadge(asset.quote_source);

            return (
              <div
                key={asset.id || asset.symbol}
                data-testid={`holding-row-${asset.symbol}`}
                onClick={() => handleSelectAsset(asset.id)}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '8px 10px',
                  backgroundColor: FUI_TOKENS.bgCarbon,
                  border: `1px solid ${isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
                  cursor: 'pointer',
                  fontSize: '12px',
                  borderRadius: '0px',
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectAsset(asset.id);
                    }}
                    style={{
                      ...BUTTON_STYLE,
                      padding: '2px 8px',
                      minHeight: '26px',
                      borderColor: isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline,
                      color: isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.inkStark,
                    }}
                  >
                    {asset.symbol}
                  </button>
                  <span style={{ color: FUI_TOKENS.inkMuted }}>{asset.name}</span>
                  <FuiBadge tone="cyan">{ASSET_CLASS_LABELS[asset.asset_class]}</FuiBadge>
                  <FuiBadge tone="amber">{quoteBadge}</FuiBadge>
                  {metrics.isAlertTriggered && (
                    <FuiBadge tone="vermilion">ALERT TRIGGERED</FuiBadge>
                  )}
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '10px',
                    fontVariantNumeric: 'tabular-nums',
                    borderRadius: '0px',
                  }}
                >
                  <span>QTY: {metrics.quantityNum}</span>
                  <span>
                    PRICE:{' '}
                    <PrivacyValue
                      kind="currency"
                      currency={asset.currency}
                      value={formatNativeAssetCurrency(asset.current_price_cents, asset.currency)}
                    />
                  </span>
                  <span>
                    VAL:{' '}
                    <PrivacyValue
                      kind="currency"
                      currency={asset.currency}
                      value={formatNativeAssetCurrency(metrics.valueCents, asset.currency)}
                    />
                  </span>
                  <span>
                    P&amp;L:{' '}
                    <PrivacyValue
                      kind="percent"
                      value={`${metrics.unrealizedPnlPct >= 0 ? '+' : ''}${metrics.unrealizedPnlPct.toFixed(1)}%`}
                    />
                  </span>
                  <span>
                    TGT:{' '}
                    <PrivacyValue
                      kind="percent"
                      value={`${safeFiniteNumber(asset.target_weight_pct, 0).toFixed(1)}%`}
                    />
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenEditAsset(asset);
                    }}
                    style={{ ...BUTTON_STYLE, padding: '2px 6px', minHeight: '26px' }}
                  >
                    EDIT
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteAsset(asset.id);
                    }}
                    style={{
                      ...BUTTON_STYLE,
                      padding: '2px 6px',
                      minHeight: '26px',
                      color: FUI_TOKENS.accentVermilion,
                    }}
                  >
                    DEL
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
