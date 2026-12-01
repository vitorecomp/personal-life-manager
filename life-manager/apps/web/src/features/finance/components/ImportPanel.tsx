import React, { useReducer } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FuiBadge, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  IMPORT_ACCEPT,
  INITIAL_IMPORT_STATE,
  TRANSACTIONS_TEMPLATE_PATH,
  buildImportRequest,
  canCommitImport,
  importReducer,
  importTransactions,
  readFileAsBase64,
  type AssetClass,
  type AssetCurrency,
  type ImportRowStatus,
  type ImportSourceKind,
} from '../api';
import { invalidateLedgerQueries } from '../financeQueries';
import { BUTTON_STYLE, INPUT_STYLE, PRIMARY_BUTTON_STYLE, formatNativeAssetCurrency } from '../financeStyles';

const STATUS_COLORS: Record<ImportRowStatus, string> = {
  new: FUI_TOKENS.accentPhosphor,
  duplicate: FUI_TOKENS.inkMuted,
  skipped: FUI_TOKENS.accentAmber,
  error: FUI_TOKENS.accentVermilion,
};

const CELL: React.CSSProperties = {
  padding: '4px 6px',
  borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`,
  textAlign: 'left',
  whiteSpace: 'nowrap',
};

export const TEMPLATE_COLUMNS = 'date, kind, symbol, quantity, price, fees, currency, broker, notes';

/** Same-origin link to the generic template (header + example rows). */
export function DownloadTemplateLink({ testId = 'download-template-link' }: { testId?: string }) {
  return (
    <a
      href={TRANSACTIONS_TEMPLATE_PATH}
      download="transactions-template.csv"
      data-testid={testId}
      style={{
        ...BUTTON_STYLE,
        display: 'inline-flex',
        alignItems: 'center',
        textDecoration: 'none',
        boxSizing: 'border-box',
      }}
    >
      ⤓ DOWNLOAD TEMPLATE
    </a>
  );
}

export interface ImportPanelProps {
  source: ImportSourceKind;
  onClose?: () => void;
  onDone?: (message: string) => void;
}

/**
 * B3 / template import: pick a file → dry run (each row's status, the assets it would create with
 * an editable class and currency) → confirm → summary. Files are sent once per step and never
 * stored by the backend (only the parsed transactions and the batch record).
 */
export function ImportPanel({ source, onClose, onDone }: ImportPanelProps) {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(importReducer, INITIAL_IMPORT_STATE);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    dispatch({ type: 'file_reading', filename: file.name });
    try {
      const contentBase64 = await readFileAsBase64(file);
      dispatch({ type: 'file_loaded', filename: file.name, contentBase64 });
      const result = await importTransactions({ filename: file.name, content_base64: contentBase64, dry_run: true });
      dispatch({ type: 'preview_loaded', result });
    } catch (err: any) {
      dispatch({ type: 'failed', message: String(err?.message || 'Could not read or preview the file.') });
    }
  };

  const handleConfirm = async () => {
    const body = buildImportRequest(state, false);
    if (!body || !canCommitImport(state)) return;
    dispatch({ type: 'commit_started' });
    try {
      const result = await importTransactions(body);
      dispatch({ type: 'committed', result });
      invalidateLedgerQueries(queryClient);
      onDone?.(`IMPORTED ${result.totals.new} TRANSACTIONS FROM ${body.filename}`);
    } catch (err: any) {
      dispatch({ type: 'failed', message: String(err?.message || 'The import failed; nothing was saved.') });
    }
  };

  const preview = state.preview;
  const busy = state.phase === 'reading' || state.phase === 'previewing' || state.phase === 'committing';
  const currencyOf = (ticker: string): AssetCurrency => state.choices[ticker]?.currency ?? 'BRL';

  return (
    <section
      data-testid="import-panel"
      data-import-phase={state.phase}
      data-import-source={source}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.accentCyan}`,
        fontSize: '12px',
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', borderRadius: '0px' }}>
        <strong>
          {source === 'b3'
            ? 'IMPORT B3 FILE // NEGOCIAÇÃO OR MOVIMENTAÇÃO (.XLSX / .CSV)'
            : 'IMPORT TEMPLATE // US STOCKS, CRYPTO, ANYTHING OUTSIDE B3'}
        </strong>
        {onClose && (
          <button type="button" data-testid="import-close-btn" onClick={onClose} style={BUTTON_STYLE}>
            × CLOSE
          </button>
        )}
      </div>

      <div style={{ color: FUI_TOKENS.inkMuted, lineHeight: 1.5, borderRadius: '0px' }}>
        {source === 'b3' ? (
          <>
            B3 Investor Area → Extratos → <strong>Negociação</strong> (trades) or <strong>Movimentação</strong>{' '}
            (dividends, JCP, splits, bonus) → download as Excel or CSV. Rows already in the ledger show as
            duplicates; fractional tickers (…F) count as the base ticker.
          </>
        ) : (
          <>
            One row per transaction with the columns <code style={{ fontFamily: FUI_TOKENS.fontMono, fontSize: '12px', color: FUI_TOKENS.inkStark }}>{TEMPLATE_COLUMNS}</code>. Dates ISO or dd/MM/yyyy,
            decimals with a dot or a comma; kinds: buy, sell, dividend, jcp, split, bonus, fee, transfer_in,
            transfer_out.
          </>
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}>
        <label style={{ ...BUTTON_STYLE, position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span>{state.filename ? 'CHOOSE ANOTHER FILE' : 'CHOOSE FILE'}</span>
          <input
            type="file"
            accept={IMPORT_ACCEPT[source]}
            data-testid="import-file-input"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              void handleFile(file);
            }}
            style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, overflow: 'hidden' }}
          />
        </label>
        {source === 'template' && <DownloadTemplateLink testId="import-template-download" />}
        {state.filename && <span data-testid="import-filename">{state.filename}</span>}
        {busy && (
          <span data-testid="import-busy" style={{ color: FUI_TOKENS.accentCyan }}>
            {state.phase === 'committing' ? 'IMPORTING…' : 'READING & CHECKING (DRY RUN)…'}
          </span>
        )}
      </div>

      {state.error && (
        <div
          role="alert"
          data-testid="import-error"
          style={{
            padding: '6px 10px',
            border: `1px solid ${FUI_TOKENS.accentVermilion}`,
            color: FUI_TOKENS.accentVermilion,
            borderRadius: '0px',
          }}
        >
          {state.error}
        </div>
      )}

      {state.phase === 'done' && state.summary && (
        <div
          data-testid="import-summary"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            padding: '8px 10px',
            border: `1px solid ${FUI_TOKENS.accentPhosphor}`,
            color: FUI_TOKENS.accentPhosphor,
            borderRadius: '0px',
          }}
        >
          <span>
            IMPORTED {state.summary.totals.new} ROWS · {state.summary.totals.duplicate} DUPLICATE ·{' '}
            {state.summary.totals.skipped} SKIPPED · {state.summary.totals.error} ERROR
            {state.summary.batch_id ? ` // BATCH ${state.summary.batch_id.slice(0, 8)}` : ''}
          </span>
          <button
            type="button"
            data-testid="import-again-btn"
            onClick={() => dispatch({ type: 'reset' })}
            style={BUTTON_STYLE}
          >
            IMPORT ANOTHER FILE
          </button>
        </div>
      )}

      {preview && state.phase !== 'done' && (
        <div data-testid="import-preview" style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', borderRadius: '0px' }}>
            <FuiBadge tone="phosphor">
              <span data-testid="import-total-new">NEW {preview.totals.new}</span>
            </FuiBadge>
            <FuiBadge tone="muted">
              <span data-testid="import-total-duplicate">DUPLICATE {preview.totals.duplicate}</span>
            </FuiBadge>
            <FuiBadge tone="amber">
              <span data-testid="import-total-skipped">SKIPPED {preview.totals.skipped}</span>
            </FuiBadge>
            <FuiBadge tone="vermilion">
              <span data-testid="import-total-error">ERROR {preview.totals.error}</span>
            </FuiBadge>
          </div>

          {preview.new_assets.length > 0 && (
            <div data-testid="import-new-assets" style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderRadius: '0px' }}>
              <strong>NEW ASSETS CREATED ON CONFIRM — CHECK THE CLASS AND CURRENCY</strong>
              {preview.new_assets.map((asset) => {
                const choice = state.choices[asset.ticker] ?? { asset_class: asset.asset_class, currency: asset.currency };
                return (
                  <div
                    key={asset.ticker}
                    data-testid={`import-new-asset-${asset.ticker}`}
                    style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderRadius: '0px' }}
                  >
                    <span style={{ minWidth: '90px', fontWeight: 700 }}>{asset.ticker}</span>
                    <select
                      aria-label={`${asset.ticker} asset class`}
                      data-testid={`import-class-${asset.ticker}`}
                      value={choice.asset_class}
                      disabled={state.phase !== 'preview'}
                      onChange={(e) =>
                        dispatch({ type: 'choice_changed', ticker: asset.ticker, asset_class: e.target.value as AssetClass })
                      }
                      style={INPUT_STYLE}
                    >
                      {ASSET_CLASSES.map((cls) => (
                        <option key={cls} value={cls}>
                          {ASSET_CLASS_LABELS[cls]}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`${asset.ticker} currency`}
                      data-testid={`import-currency-${asset.ticker}`}
                      value={choice.currency}
                      disabled={state.phase !== 'preview'}
                      onChange={(e) =>
                        dispatch({ type: 'choice_changed', ticker: asset.ticker, currency: e.target.value as AssetCurrency })
                      }
                      style={INPUT_STYLE}
                    >
                      <option value="BRL">BRL</option>
                      <option value="USD">USD</option>
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ maxHeight: '280px', overflow: 'auto', border: `1px solid ${FUI_TOKENS.borderHairline}`, borderRadius: '0px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' }}>
              <thead>
                <tr style={{ color: FUI_TOKENS.inkMuted }}>
                  {['ROW', 'DATE', 'KIND', 'TICKER', 'QTY', 'PRICE', 'TOTAL', 'STATUS', 'REASON'].map((h) => (
                    <th key={h} style={CELL}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={`${row.row}-${row.ticker}`} data-testid={`import-row-${row.row}`} data-status={row.status}>
                    <td style={CELL}>{row.row}</td>
                    <td style={CELL}>{row.date}</td>
                    <td style={CELL}>{row.kind.toUpperCase()}</td>
                    <td style={CELL}>{row.ticker}</td>
                    <td style={CELL}>{row.quantity}</td>
                    <td style={CELL}>
                      {row.price_cents !== null ? (
                        <PrivacyValue
                          kind="currency"
                          currency={currencyOf(row.ticker)}
                          value={formatNativeAssetCurrency(row.price_cents, currencyOf(row.ticker))}
                        />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td style={CELL}>
                      {row.total_cents !== null ? (
                        <PrivacyValue
                          kind="currency"
                          currency={currencyOf(row.ticker)}
                          value={formatNativeAssetCurrency(row.total_cents, currencyOf(row.ticker))}
                        />
                      ) : (
                        '—'
                      )}
                    </td>
                    <td style={{ ...CELL, color: STATUS_COLORS[row.status], fontWeight: 700 }}>
                      {row.status.toUpperCase()}
                    </td>
                    <td style={{ ...CELL, whiteSpace: 'normal', color: FUI_TOKENS.inkMuted }}>{row.reason ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', borderRadius: '0px' }}>
            <button
              type="button"
              data-testid="import-confirm-btn"
              disabled={!canCommitImport(state)}
              onClick={() => void handleConfirm()}
              style={{ ...PRIMARY_BUTTON_STYLE, opacity: canCommitImport(state) ? 1 : 0.5 }}
            >
              {state.phase === 'committing' ? 'IMPORTING…' : `CONFIRM IMPORT (${preview.totals.new} NEW)`}
            </button>
            <button
              type="button"
              data-testid="import-cancel-btn"
              disabled={state.phase === 'committing'}
              onClick={() => dispatch({ type: 'reset' })}
              style={BUTTON_STYLE}
            >
              DISCARD
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
