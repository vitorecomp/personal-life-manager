import { FuiBadge, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import { computeHoldingMetrics, formatQuoteSourceBadge } from '../api';
import { BUTTON_STYLE, PRIMARY_BUTTON_STYLE, formatNativeAssetCurrency } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type WatchlistTableSectionProps = Pick<
  FinanceData,
  | 'watchlist'
  | 'resolvedSelectedAsset'
  | 'fxUsdBrl'
  | 'handleSelectAsset'
  | 'handlePromoteAsset'
  | 'handleDeleteAsset'
>;

/** Watchlist & price alert bands table (`in_portfolio = false`) with 1-click promote. */
export function WatchlistTableSection({
  watchlist,
  resolvedSelectedAsset,
  fxUsdBrl,
  handleSelectAsset,
  handlePromoteAsset,
  handleDeleteAsset,
}: WatchlistTableSectionProps) {
  return (
    <div
      data-testid="watchlist-table-panel"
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
          WATCHLIST &amp; TARGET ALERT BANDS ({watchlist.length})
        </strong>
        <FuiBadge tone="cyan">1-CLICK PROMOTE</FuiBadge>
      </div>

      {watchlist.length === 0 ? (
        <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, padding: '8px 0', borderRadius: '0px' }}>
          [NO WATCHLIST TICKERS — ADD WATCHLIST ITEMS TO TRACK ENTRY ALERTS]
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderRadius: '0px' }}>
          {watchlist.map((asset) => {
            const metrics = computeHoldingMetrics(asset, fxUsdBrl);
            const isSelected = resolvedSelectedAsset?.id === asset.id;
            const quoteBadge = formatQuoteSourceBadge(asset.quote_source);

            return (
              <div
                key={asset.id || asset.symbol}
                data-testid={`watchlist-row-${asset.symbol}`}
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
                    }}
                  >
                    {asset.symbol}
                  </button>
                  <span style={{ color: FUI_TOKENS.inkMuted }}>{asset.name}</span>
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
                    gap: '8px',
                    fontVariantNumeric: 'tabular-nums',
                    borderRadius: '0px',
                  }}
                >
                  <span>
                    SPOT:{' '}
                    <PrivacyValue
                      kind="currency"
                      currency={asset.currency}
                      value={formatNativeAssetCurrency(asset.current_price_cents, asset.currency)}
                    />
                  </span>
                  {asset.alert_low_cents !== null && (
                    <span>
                      LOW:{' '}
                      <PrivacyValue
                        kind="currency"
                        currency={asset.currency}
                        value={formatNativeAssetCurrency(asset.alert_low_cents, asset.currency)}
                      />
                    </span>
                  )}
                  {asset.alert_high_cents !== null && (
                    <span>
                      HIGH:{' '}
                      <PrivacyValue
                        kind="currency"
                        currency={asset.currency}
                        value={formatNativeAssetCurrency(asset.alert_high_cents, asset.currency)}
                      />
                    </span>
                  )}
                  <button
                    type="button"
                    data-testid={`promote-watchlist-${asset.symbol}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handlePromoteAsset(asset);
                    }}
                    style={{
                      ...PRIMARY_BUTTON_STYLE,
                      padding: '2px 8px',
                      minHeight: '26px',
                    }}
                  >
                    ↑ PROMOTE TO HOLDINGS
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
