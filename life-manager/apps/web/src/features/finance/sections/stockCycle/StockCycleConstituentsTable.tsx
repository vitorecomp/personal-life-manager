import React from 'react';
import { FuiPanel, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import { computeHoldingMetrics, convertCurrencyCents, safeFiniteNumber } from '../../api';
import type { StockCycleData } from '../../hooks/useStockCycleData';
import { formatAssetMoney } from '../../stockCycleModel';
import { CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

export type StockCycleConstituentsTableProps = Pick<
  StockCycleData,
  'selectedAssets' | 'baseCurrency' | 'fxUsdBrl' | 'weightingMode' | 'handleSelectSingleStock'
>;

/** Selected constituents breakdown: quantity, native price, converted value and cycle weight. */
export function StockCycleConstituentsTable({
  selectedAssets,
  baseCurrency,
  fxUsdBrl,
  weightingMode,
  handleSelectSingleStock,
}: StockCycleConstituentsTableProps) {
  return (
    <FuiPanel
      headerProps={{
        title: 'SELECTED CYCLE CONSTITUENTS // WEIGHT & VALUATION MATRIX',
        code: `${selectedAssets.length} ACTIVE`,
        accent: 'cyan',
      }}
    >
      <div
        data-testid="stock-cycle-constituents"
        style={{
          overflowX: 'auto',
          borderRadius: '0px',
        }}
      >
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          <thead>
            <tr
              style={{
                borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`,
                color: FUI_TOKENS.inkMuted,
                textAlign: 'left',
                borderRadius: '0px',
              }}
            >
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>TICKER</th>
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>NAME</th>
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>QTY</th>
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>NATIVE PRICE</th>
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>
                VALUE ({baseCurrency})
              </th>
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>CYCLE WEIGHT</th>
              <th style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>ACTION</th>
            </tr>
          </thead>
          <tbody>
            {(() => {
              const quantities = selectedAssets.map((a) =>
                Math.max(0, safeFiniteNumber(a.quantity, 0)),
              );
              const totalQty = quantities.reduce((acc, q) => acc + q, 0);

              return selectedAssets.map((asset, idx) => {
                const holding = computeHoldingMetrics(asset, fxUsdBrl);
                const convertedValueCents = convertCurrencyCents(
                  holding.valueCents,
                  asset.currency,
                  baseCurrency,
                  fxUsdBrl,
                );
                const weightPct =
                  weightingMode === 'PORTFOLIO_WEIGHTED' && totalQty > 0
                    ? ((quantities[idx] ?? 0) / totalQty) * 100
                    : 100 / Math.max(1, selectedAssets.length);

                return (
                  <tr
                    key={asset.id || asset.symbol}
                    data-testid={`stock-cycle-constituent-${asset.symbol}`}
                    style={{
                      borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`,
                      borderRadius: '0px',
                    }}
                  >
                    <td
                      style={{
                        padding: '8px',
                        fontWeight: 700,
                        color: FUI_TOKENS.accentOrange,
                        fontSize: '12px',
                        borderRadius: '0px',
                      }}
                    >
                      {asset.symbol}
                    </td>
                    <td style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>
                      {asset.name}
                    </td>
                    <td
                      style={{
                        padding: '8px',
                        fontVariantNumeric: 'tabular-nums',
                        fontSize: '12px',
                        borderRadius: '0px',
                      }}
                    >
                      {asset.quantity}
                    </td>
                    <td
                      style={{
                        padding: '8px',
                        fontVariantNumeric: 'tabular-nums',
                        fontSize: '12px',
                        borderRadius: '0px',
                      }}
                    >
                      <PrivacyValue
                        kind="currency"
                        currency={asset.currency}
                        value={formatAssetMoney(asset.current_price_cents, asset.currency)}
                      />
                    </td>
                    <td
                      style={{
                        padding: '8px',
                        fontVariantNumeric: 'tabular-nums',
                        fontSize: '12px',
                        borderRadius: '0px',
                      }}
                    >
                      <PrivacyValue
                        kind="currency"
                        currency={baseCurrency}
                        value={formatAssetMoney(convertedValueCents, baseCurrency)}
                      />
                    </td>
                    <td
                      style={{
                        padding: '8px',
                        fontVariantNumeric: 'tabular-nums',
                        color: FUI_TOKENS.accentCyan,
                        fontSize: '12px',
                        borderRadius: '0px',
                      }}
                    >
                      {weightPct.toFixed(1)}%
                    </td>
                    <td style={{ padding: '8px', fontSize: '12px', borderRadius: '0px' }}>
                      <button
                        type="button"
                        data-testid={`stock-cycle-solo-${asset.symbol}`}
                        onClick={() => handleSelectSingleStock(asset.symbol)}
                        style={CONTROL_BUTTON_STYLE}
                      >
                        SOLO VIEW
                      </button>
                    </td>
                  </tr>
                );
              });
            })()}
          </tbody>
        </table>
      </div>
    </FuiPanel>
  );
}
