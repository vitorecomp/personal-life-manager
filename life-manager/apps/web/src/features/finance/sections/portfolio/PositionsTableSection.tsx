import React from 'react';
import { FuiBadge, FuiPanel, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import {
  ASSET_CLASS_LABELS,
  formatSignedPct,
  type PositionDto,
  type PositionSortKey,
} from '../../api';
import type { PortfolioData } from '../../hooks/usePortfolioData';
import { formatNativeAssetCurrency } from '../../financeStyles';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

type PositionsTableSectionProps = Pick<
  PortfolioData,
  | 'positionsResponse'
  | 'positionsLoading'
  | 'positionsFailed'
  | 'sortedPositions'
  | 'closedCount'
  | 'sortKey'
  | 'sortDir'
  | 'handleSort'
  | 'showClosed'
  | 'setShowClosed'
  | 'currency'
> & {
  onOpenStockCycle: (symbol: string) => void;
};

const CELL: React.CSSProperties = {
  padding: '6px 8px',
  borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`,
  textAlign: 'right',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};

const COLUMNS: Array<{ key: PositionSortKey | null; label: string; align?: 'left' }> = [
  { key: 'symbol', label: 'SYMBOL', align: 'left' },
  { key: 'asset_class', label: 'CLASS', align: 'left' },
  { key: 'quantity', label: 'QTY' },
  { key: null, label: 'AVG COST' },
  { key: null, label: 'PRICE' },
  { key: 'cost_basis_base_cents', label: 'COST (BASE)' },
  { key: 'market_value_base_cents', label: 'VALUE (BASE)' },
  { key: 'unrealized_pnl_base_cents', label: 'P&L (BASE)' },
  { key: 'unrealized_pnl_base_pct', label: 'P&L %' },
  { key: 'realized_pnl_cents', label: 'REALIZED' },
  { key: 'dividends_cents', label: 'DIVIDENDS' },
  { key: 'total_return_pct', label: 'TOTAL RET %' },
  { key: 'day_change_pct', label: 'DAY %' },
  { key: 'weight_pct', label: 'WEIGHT' },
];

function pnlColor(value: number): string {
  if (value > 0) return FUI_TOKENS.accentPhosphor;
  if (value < 0) return FUI_TOKENS.accentOrange;
  return FUI_TOKENS.inkMuted;
}

function Money({ cents, currency, color, testId }: { cents: number; currency: 'BRL' | 'USD'; color?: string; testId?: string }) {
  return (
    <PrivacyValue
      data-testid={testId}
      kind="currency"
      currency={currency}
      value={formatNativeAssetCurrency(cents, currency)}
      style={color ? { color } : undefined}
    />
  );
}

function PositionRow({
  p,
  base,
  onOpen,
}: {
  p: PositionDto;
  base: 'BRL' | 'USD';
  onOpen: (symbol: string) => void;
}) {
  return (
    <tr
      data-testid={`position-row-${p.symbol}`}
      data-closed={p.closed ? 'true' : 'false'}
      tabIndex={0}
      title={`Open ${p.symbol} candles in Stock Cycle`}
      onClick={() => onOpen(p.symbol)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen(p.symbol);
      }}
      style={{ cursor: 'pointer', opacity: p.closed ? 0.6 : 1 }}
    >
      <td style={{ ...CELL, textAlign: 'left', fontWeight: 700 }}>
        {p.symbol}{' '}
        {p.closed && (
          <FuiBadge tone="muted" style={{ marginLeft: '4px' }}>
            CLOSED
          </FuiBadge>
        )}
        {p.name && <div style={{ fontWeight: 400, color: FUI_TOKENS.inkMuted }}>{p.name}</div>}
      </td>
      <td style={{ ...CELL, textAlign: 'left', color: FUI_TOKENS.inkMuted }}>
        {ASSET_CLASS_LABELS[p.asset_class]} · {p.currency}
      </td>
      <td style={CELL}>{p.quantity}</td>
      <td style={CELL}>
        <Money cents={p.avg_cost_cents} currency={p.currency} />
      </td>
      <td style={CELL}>{p.closed ? '—' : <Money cents={p.price_cents} currency={p.currency} />}</td>
      <td style={CELL} title={p.cost_basis_base_estimated ? 'Estimated at today’s FX' : 'At each trade date’s FX'}>
        {p.closed ? '—' : <Money cents={p.cost_basis_base_cents} currency={base} />}
        {!p.closed && p.cost_basis_base_estimated ? '*' : ''}
      </td>
      <td style={CELL}>{p.closed ? '—' : <Money cents={p.market_value_base_cents} currency={base} />}</td>
      <td style={CELL}>
        {p.closed ? (
          '—'
        ) : (
          <Money
            cents={p.unrealized_pnl_base_cents}
            currency={base}
            color={pnlColor(p.unrealized_pnl_base_cents)}
            testId={`position-pnl-${p.symbol}`}
          />
        )}
      </td>
      <td style={{ ...CELL, color: pnlColor(p.unrealized_pnl_base_pct) }} data-testid={`position-pnl-pct-${p.symbol}`}>
        {p.closed ? '—' : formatSignedPct(p.unrealized_pnl_base_pct)}
      </td>
      <td style={CELL}>
        <Money cents={p.realized_pnl_cents} currency={p.currency} color={pnlColor(p.realized_pnl_cents)} />
      </td>
      <td style={CELL}>
        <Money cents={p.dividends_cents} currency={p.currency} />
      </td>
      <td style={{ ...CELL, color: pnlColor(p.total_return_pct) }}>{formatSignedPct(p.total_return_pct)}</td>
      <td style={{ ...CELL, color: pnlColor(p.day_change_pct ?? 0) }}>
        {p.day_change_pct === null || p.closed ? '—' : formatSignedPct(p.day_change_pct)}
      </td>
      <td style={CELL}>{p.closed ? '—' : `${p.weight_pct.toFixed(1)}%`}</td>
    </tr>
  );
}

/** 3) Positions P&L: sortable, open then closed, totals row; a row opens its candles in Stock Cycle. */
export function PositionsTableSection({
  positionsResponse,
  positionsLoading,
  positionsFailed,
  sortedPositions,
  closedCount,
  sortKey,
  sortDir,
  handleSort,
  showClosed,
  setShowClosed,
  currency,
  onOpenStockCycle,
}: PositionsTableSectionProps) {
  const base = positionsResponse?.currency ?? currency;
  const totals = positionsResponse?.totals;

  return (
    <FuiPanel
      data-testid="portfolio-positions-section"
      headerProps={{
        title: `POSITIONS // P&L IN ${base} (COST AT TRADE-DATE FX)`,
        code: `${sortedPositions.length} ROWS`,
        accent: 'phosphor',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderRadius: '0px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
          <button
            type="button"
            data-testid="positions-toggle-closed"
            aria-pressed={showClosed}
            onClick={() => setShowClosed((prev) => !prev)}
            style={showClosed ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            {showClosed ? `HIDE CLOSED (${closedCount})` : `SHOW CLOSED (${closedCount})`}
          </button>
          <span style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted }}>
            P&L (BASE) = VALUE − COST, BOTH IN {base}: IT INCLUDES THE CURRENCY EFFECT. REALIZED AND DIVIDENDS IN THE
            ASSET'S CURRENCY.
          </span>
        </div>
        <div style={{ overflowX: 'auto', border: `1px solid ${FUI_TOKENS.borderHairline}`, borderRadius: '0px' }}>
          <table
            data-testid="positions-table"
            style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', fontFamily: FUI_TOKENS.fontMono }}
          >
            <thead>
              <tr style={{ color: FUI_TOKENS.inkMuted }}>
                {COLUMNS.map((col) => {
                  const active = col.key !== null && col.key === sortKey;
                  return (
                    <th
                      key={col.label}
                      aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                      style={{ ...CELL, textAlign: col.align ?? 'right', fontWeight: 600 }}
                    >
                      {col.key ? (
                        <button
                          type="button"
                          data-testid={`positions-sort-${col.key}`}
                          onClick={() => handleSort(col.key!)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            color: active ? FUI_TOKENS.accentOrange : FUI_TOKENS.inkMuted,
                            fontFamily: FUI_TOKENS.fontMono,
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                            borderRadius: '0px',
                          }}
                        >
                          {col.label}
                          {active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                        </button>
                      ) : (
                        col.label
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sortedPositions.length === 0 && (
                <tr>
                  <td colSpan={COLUMNS.length} style={{ ...CELL, textAlign: 'left', color: FUI_TOKENS.inkMuted }}>
                    {positionsFailed
                      ? 'COULD NOT LOAD POSITIONS'
                      : positionsLoading
                        ? 'LOADING POSITIONS…'
                        : 'NO POSITIONS YET — ADD OR IMPORT TRANSACTIONS BELOW'}
                  </td>
                </tr>
              )}
              {sortedPositions.map((p) => (
                <PositionRow key={`${p.asset_id}-${p.symbol}`} p={p} base={base} onOpen={onOpenStockCycle} />
              ))}
            </tbody>
            {totals && sortedPositions.length > 0 && (
              <tfoot>
                <tr data-testid="positions-totals-row" style={{ fontWeight: 700, backgroundColor: FUI_TOKENS.bgPanel }}>
                  <td style={{ ...CELL, textAlign: 'left' }}>TOTAL</td>
                  <td style={CELL} />
                  <td style={CELL} />
                  <td style={CELL} />
                  <td style={CELL} />
                  <td style={CELL}>
                    <Money cents={totals.cost_basis_base_cents} currency={base} testId="positions-total-cost" />
                  </td>
                  <td style={CELL}>
                    <Money cents={totals.market_value_base_cents} currency={base} testId="positions-total-value" />
                  </td>
                  <td style={CELL}>
                    <Money
                      cents={totals.unrealized_pnl_base_cents}
                      currency={base}
                      color={pnlColor(totals.unrealized_pnl_base_cents)}
                      testId="positions-total-pnl"
                    />
                  </td>
                  <td style={{ ...CELL, color: pnlColor(totals.unrealized_pnl_base_pct) }} data-testid="positions-total-pnl-pct">
                    {formatSignedPct(totals.unrealized_pnl_base_pct)}
                  </td>
                  <td style={CELL}>
                    <Money
                      cents={totals.realized_pnl_base_cents}
                      currency={base}
                      color={pnlColor(totals.realized_pnl_base_cents)}
                    />
                  </td>
                  <td style={CELL}>
                    <Money cents={totals.dividends_base_cents} currency={base} />
                  </td>
                  <td style={{ ...CELL, color: pnlColor(totals.total_return_pct) }} data-testid="positions-total-return-pct">
                    {formatSignedPct(totals.total_return_pct)}
                  </td>
                  <td style={CELL} />
                  <td style={CELL}>100%</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </FuiPanel>
  );
}
