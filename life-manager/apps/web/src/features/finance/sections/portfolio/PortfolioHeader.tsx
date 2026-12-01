import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { ASSET_CURRENCIES, PORTFOLIO_RANGES } from '../../api';
import type { PortfolioData } from '../../hooks/usePortfolioData';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

type PortfolioHeaderProps = Pick<
  PortfolioData,
  | 'range'
  | 'setRange'
  | 'currency'
  | 'setCurrency'
  | 'isMasked'
  | 'toggleMask'
  | 'handleRefresh'
  | 'isRefreshing'
  | 'history'
  | 'statusBanner'
  | 'errorBanner'
>;

/** Range selector (1M/6M/1Y/YTD/ALL), BRL/USD base currency, quote refresh, privacy mask, banners. */
export function PortfolioHeader({
  range,
  setRange,
  currency,
  setCurrency,
  isMasked,
  toggleMask,
  handleRefresh,
  isRefreshing,
  history,
  statusBanner,
  errorBanner,
}: PortfolioHeaderProps) {
  return (
    <FuiPanel
      data-testid="portfolio-header"
      headerProps={{
        title: 'FINANCE // PORTFOLIO PERFORMANCE, P&L & LEDGER',
        code: 'MOD_11C // PORTFOLIO',
        accent: 'orange',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            borderRadius: '0px',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px', borderRadius: '0px' }}>
            <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, marginRight: '4px' }}>RANGE:</span>
            {PORTFOLIO_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                data-testid={`portfolio-range-${r}`}
                aria-pressed={range === r}
                onClick={() => setRange(r)}
                style={range === r ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
              >
                {r}
              </button>
            ))}
            <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, margin: '0 4px 0 12px' }}>BASE:</span>
            {ASSET_CURRENCIES.map((c) => (
              <button
                key={c}
                type="button"
                data-testid={`portfolio-currency-${c.toLowerCase()}`}
                aria-pressed={currency === c}
                onClick={() => setCurrency(c)}
                style={currency === c ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
              >
                {c}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', borderRadius: '0px' }}>
            {history?.as_of && <FuiBadge tone="muted">AS OF {history.as_of.slice(0, 16).replace('T', ' ')}</FuiBadge>}
            <button
              type="button"
              data-testid="portfolio-refresh-btn"
              disabled={isRefreshing}
              onClick={() => void handleRefresh()}
              style={CONTROL_BUTTON_STYLE}
            >
              {isRefreshing ? 'REFRESHING…' : '↻ REFRESH QUOTES'}
            </button>
            <button
              type="button"
              data-testid="finance-privacy-toggle"
              aria-pressed={isMasked}
              aria-label={isMasked ? 'Disable privacy mask' : 'Enable privacy mask'}
              onClick={toggleMask}
              style={isMasked ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
            >
              {isMasked ? '👁 PRIVACY: MASKED' : '👁 PRIVACY'}
            </button>
          </div>
        </div>
        {errorBanner && (
          <div
            role="alert"
            data-testid="portfolio-error-banner"
            style={{
              padding: '6px 10px',
              border: `1px solid ${FUI_TOKENS.accentVermilion}`,
              color: FUI_TOKENS.accentVermilion,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            [ERROR // MOD_11C]: {errorBanner}
          </div>
        )}
        {statusBanner && (
          <div
            data-testid="portfolio-status-banner"
            style={{
              padding: '6px 10px',
              border: `1px solid ${FUI_TOKENS.accentPhosphor}`,
              color: FUI_TOKENS.accentPhosphor,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            [OK // MOD_11C]: {statusBanner}
          </div>
        )}
      </div>
    </FuiPanel>
  );
}
