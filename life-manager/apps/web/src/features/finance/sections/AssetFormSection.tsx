import { FUI_TOKENS } from '@hermes/ui';
import { ASSET_CLASSES, ASSET_CLASS_LABELS, type AssetClass, type AssetCurrency } from '../api';
import { INPUT_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';
import { FixedIncomeFields } from '../components/FixedIncomeFields';

type AssetFormSectionProps = Pick<
  FinanceData,
  | 'editingAssetId'
  | 'assetSymbol'
  | 'setAssetSymbol'
  | 'assetName'
  | 'setAssetName'
  | 'assetClass'
  | 'setAssetClass'
  | 'assetCurrency'
  | 'setAssetCurrency'
  | 'assetInPortfolio'
  | 'setAssetInPortfolio'
  | 'assetQuantity'
  | 'setAssetQuantity'
  | 'assetAvgCostCents'
  | 'setAssetAvgCostCents'
  | 'assetPriceCents'
  | 'setAssetPriceCents'
  | 'assetTargetWeightPct'
  | 'setAssetTargetWeightPct'
  | 'assetAlertLowCents'
  | 'setAssetAlertLowCents'
  | 'assetAlertHighCents'
  | 'setAssetAlertHighCents'
  | 'assetFixedIncome'
  | 'setAssetFixedIncome'
  | 'handleSaveAsset'
>;

/** Collapsible add / edit asset form (holding or watchlist). */
export function AssetFormSection({
  editingAssetId,
  assetSymbol,
  setAssetSymbol,
  assetName,
  setAssetName,
  assetClass,
  setAssetClass,
  assetCurrency,
  setAssetCurrency,
  assetInPortfolio,
  setAssetInPortfolio,
  assetQuantity,
  setAssetQuantity,
  assetAvgCostCents,
  setAssetAvgCostCents,
  assetPriceCents,
  setAssetPriceCents,
  assetTargetWeightPct,
  setAssetTargetWeightPct,
  assetAlertLowCents,
  setAssetAlertLowCents,
  assetAlertHighCents,
  setAssetAlertHighCents,
  assetFixedIncome,
  setAssetFixedIncome,
  handleSaveAsset,
}: AssetFormSectionProps) {
  return (
    <form
      data-testid="finance-asset-form"
      onSubmit={(e) => void handleSaveAsset(e)}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
        gap: '10px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.accentOrange}`,
        borderRadius: '0px',
      }}
    >
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>SYMBOL (TICKER)</span>
        <input
          type="text"
          data-testid="asset-symbol-input"
          value={assetSymbol}
          onChange={(e) => setAssetSymbol(e.target.value)}
          placeholder="PETR4 / VWRA / BTC"
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>ASSET NAME</span>
        <input
          type="text"
          data-testid="asset-name-input"
          value={assetName}
          onChange={(e) => setAssetName(e.target.value)}
          placeholder="Petrobras PN"
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>ASSET CLASS</span>
        <select
          data-testid="asset-class-select"
          value={assetClass}
          onChange={(e) => setAssetClass(e.target.value as AssetClass)}
          style={INPUT_STYLE}
        >
          {ASSET_CLASSES.map((cls) => (
            <option key={cls} value={cls}>
              {ASSET_CLASS_LABELS[cls]}
            </option>
          ))}
        </select>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>CURRENCY</span>
        <select
          data-testid="asset-currency-select"
          value={assetCurrency}
          onChange={(e) => setAssetCurrency(e.target.value as AssetCurrency)}
          style={INPUT_STYLE}
        >
          <option value="BRL">BRL</option>
          <option value="USD">USD</option>
        </select>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>PORTFOLIO MODE</span>
        <select
          data-testid="asset-mode-select"
          value={assetInPortfolio ? 'holding' : 'watchlist'}
          onChange={(e) => setAssetInPortfolio(e.target.value === 'holding')}
          style={INPUT_STYLE}
        >
          <option value="holding">ACTIVE HOLDING</option>
          <option value="watchlist">WATCHLIST ONLY</option>
        </select>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>QUANTITY</span>
        <input
          type="number"
          step="any"
          data-testid="asset-quantity-input"
          value={assetQuantity}
          onChange={(e) => setAssetQuantity(e.target.value)}
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>AVG COST (CENTS)</span>
        <input
          type="number"
          data-testid="asset-avg-cost-input"
          value={assetAvgCostCents}
          onChange={(e) => setAssetAvgCostCents(e.target.value)}
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>CURRENT PRICE (CENTS)</span>
        <input
          type="number"
          data-testid="asset-price-input"
          value={assetPriceCents}
          onChange={(e) => setAssetPriceCents(e.target.value)}
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>TARGET WEIGHT (%)</span>
        <input
          type="number"
          step="0.1"
          data-testid="asset-target-weight-input"
          value={assetTargetWeightPct}
          onChange={(e) => setAssetTargetWeightPct(e.target.value)}
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>ALERT LOW (CENTS)</span>
        <input
          type="number"
          data-testid="asset-alert-low-input"
          value={assetAlertLowCents}
          onChange={(e) => setAssetAlertLowCents(e.target.value)}
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', borderRadius: '0px' }}>
        <span>ALERT HIGH (CENTS)</span>
        <input
          type="number"
          data-testid="asset-alert-high-input"
          value={assetAlertHighCents}
          onChange={(e) => setAssetAlertHighCents(e.target.value)}
          style={INPUT_STYLE}
        />
      </label>
      {assetClass === 'br_fixed_income' && (
        <FixedIncomeFields values={assetFixedIncome} onChange={setAssetFixedIncome} testIdPrefix="asset" />
      )}
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '8px', borderRadius: '0px' }}>
        <button type="submit" data-testid="save-asset-btn" style={PRIMARY_BUTTON_STYLE}>
          {editingAssetId ? 'UPDATE ASSET' : 'SAVE ASSET'}
        </button>
      </div>
    </form>
  );
}
