import { FuiBadge, FUI_TOKENS } from '@hermes/ui';
import { ASSET_CURRENCIES, formatQuoteSourceBadge } from '../api';
import { BUTTON_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type FinanceCommandBarProps = Pick<
  FinanceData,
  | 'isMasked'
  | 'toggleMask'
  | 'baseCurrency'
  | 'setBaseCurrency'
  | 'showAssetForm'
  | 'setShowAssetForm'
  | 'setEditingAssetId'
  | 'lastQuoteSource'
  | 'fxUsdBrl'
  | 'handleRefreshQuotes'
>;

/** Command & currency bar: base-currency toggle, FX badge, quote refresh, asset form toggle and privacy mask. */
export function FinanceCommandBar({
  isMasked,
  toggleMask,
  baseCurrency,
  setBaseCurrency,
  showAssetForm,
  setShowAssetForm,
  setEditingAssetId,
  lastQuoteSource,
  fxUsdBrl,
  handleRefreshQuotes,
}: FinanceCommandBarProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
        padding: '10px 12px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
        <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>BASE CURRENCY:</span>
        {ASSET_CURRENCIES.map((curr) => {
          const active = baseCurrency === curr;
          return (
            <button
              key={curr}
              type="button"
              data-testid={`currency-toggle-${curr.toLowerCase()}`}
              aria-pressed={active}
              onClick={() => setBaseCurrency(curr)}
              style={{
                ...BUTTON_STYLE,
                backgroundColor: active ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
                color: active ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                border: `1px solid ${active ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
              }}
            >
              {curr}
            </button>
          );
        })}

        <FuiBadge tone="amber">
          FX USD/BRL: {fxUsdBrl.toFixed(2)} ({formatQuoteSourceBadge(lastQuoteSource)})
        </FuiBadge>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
        <button
          type="button"
          data-testid="refresh-quotes-btn"
          onClick={() => void handleRefreshQuotes()}
          style={BUTTON_STYLE}
        >
          ↻ REFRESH QUOTES &amp; FX
        </button>
        <button
          type="button"
          data-testid="toggle-asset-form-btn"
          onClick={() => {
            setEditingAssetId(null);
            setShowAssetForm((prev) => !prev);
          }}
          style={PRIMARY_BUTTON_STYLE}
        >
          {showAssetForm ? '× CLOSE ASSET FORM' : '+ ADD ASSET / WATCHLIST'}
        </button>
        <button
          type="button"
          data-testid="finance-privacy-toggle"
          data-privacy-toggle="true"
          aria-pressed={isMasked}
          aria-label={isMasked ? 'Disable privacy mask' : 'Enable privacy mask'}
          onClick={toggleMask}
          style={{
            ...BUTTON_STYLE,
            backgroundColor: isMasked ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
            color: isMasked ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
            border: `1px solid ${isMasked ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
          }}
        >
          {isMasked ? '👁 PRIVACY: MASKED' : '👁 PRIVACY'}
        </button>
      </div>
    </div>
  );
}
