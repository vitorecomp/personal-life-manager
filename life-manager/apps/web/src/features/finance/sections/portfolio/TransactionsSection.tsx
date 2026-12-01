import React, { useState } from 'react';
import { FuiPanel, FUI_TOKENS, PrivacyValue } from '@hermes/ui';
import {
  TRANSACTION_KIND_LABELS,
  formatImportKind,
  transactionAmountCents,
  type PortfolioTransaction,
} from '../../api';
import { DownloadTemplateLink, ImportPanel } from '../../components/ImportPanel';
import { TransactionForm } from '../../components/TransactionForm';
import type { PortfolioData } from '../../hooks/usePortfolioData';
import { BUTTON_STYLE, INPUT_STYLE, PRIMARY_BUTTON_STYLE, formatNativeAssetCurrency } from '../../financeStyles';

type TransactionsSectionProps = Pick<
  PortfolioData,
  | 'assets'
  | 'transactions'
  | 'transactionsLoading'
  | 'txAssetFilter'
  | 'setTxAssetFilter'
  | 'ledgerPanel'
  | 'setLedgerPanel'
  | 'handleLedgerDone'
  | 'handleDeleteTransaction'
  | 'importBatches'
  | 'handleUndoImport'
>;

const CELL: React.CSSProperties = {
  padding: '5px 8px',
  borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`,
  textAlign: 'left',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};

const SMALL_BUTTON: React.CSSProperties = { ...BUTTON_STYLE, padding: '2px 8px', minHeight: '24px' };

function MaybeMoney({ cents, currency }: { cents: number | null; currency: 'BRL' | 'USD' }) {
  if (cents === null) return <>—</>;
  return <PrivacyValue kind="currency" currency={currency} value={formatNativeAssetCurrency(cents, currency)} />;
}

function TransactionRow({
  tx,
  onEdit,
  onDelete,
}: {
  tx: PortfolioTransaction;
  onEdit: (tx: PortfolioTransaction) => void;
  onDelete: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <tr data-testid={`tx-row-${tx.id}`} data-kind={tx.kind}>
      <td style={CELL}>{tx.trade_date}</td>
      <td style={{ ...CELL, fontWeight: 700 }}>{tx.symbol}</td>
      <td style={CELL}>{TRANSACTION_KIND_LABELS[tx.kind]}</td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        {tx.split_ratio ? `${tx.split_ratio}:1` : tx.quantity}
      </td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        <MaybeMoney cents={tx.price_cents} currency={tx.currency} />
      </td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        <MaybeMoney cents={tx.fees_cents || null} currency={tx.currency} />
      </td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        <MaybeMoney cents={transactionAmountCents(tx)} currency={tx.currency} />
      </td>
      <td style={{ ...CELL, color: FUI_TOKENS.inkMuted }}>{tx.broker || '—'}</td>
      <td style={{ ...CELL, color: FUI_TOKENS.inkMuted }}>{tx.source === 'b3_import' ? 'B3 IMPORT' : tx.source.toUpperCase().replace(/_/g, ' ')}</td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        {confirming ? (
          <span style={{ display: 'inline-flex', gap: '4px' }}>
            <button
              type="button"
              data-testid={`tx-delete-confirm-${tx.id}`}
              onClick={() => {
                setConfirming(false);
                onDelete(tx.id);
              }}
              style={{ ...SMALL_BUTTON, color: FUI_TOKENS.accentVermilion, borderColor: FUI_TOKENS.accentVermilion }}
            >
              CONFIRM DELETE
            </button>
            <button type="button" data-testid={`tx-delete-cancel-${tx.id}`} onClick={() => setConfirming(false)} style={SMALL_BUTTON}>
              KEEP
            </button>
          </span>
        ) : (
          <span style={{ display: 'inline-flex', gap: '4px' }}>
            <button type="button" data-testid={`tx-edit-${tx.id}`} onClick={() => onEdit(tx)} style={SMALL_BUTTON}>
              EDIT
            </button>
            <button type="button" data-testid={`tx-delete-${tx.id}`} onClick={() => setConfirming(true)} style={SMALL_BUTTON}>
              DELETE
            </button>
          </span>
        )}
      </td>
    </tr>
  );
}

function ImportBatchRow({
  batch,
  onUndo,
}: {
  batch: PortfolioData['importBatches'][number];
  onUndo: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <tr data-testid={`import-batch-${batch.id}`}>
      <td style={CELL}>{batch.created_at.slice(0, 16).replace('T', ' ')}</td>
      <td style={{ ...CELL, fontWeight: 700 }}>{batch.filename || '—'}</td>
      <td style={CELL}>{formatImportKind(batch.kind)}</td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        {batch.rows_imported} / {batch.rows_total} IMPORTED · {batch.rows_duplicate} DUP · {batch.rows_skipped} SKIPPED
      </td>
      <td style={{ ...CELL, textAlign: 'right' }}>
        {confirming ? (
          <span style={{ display: 'inline-flex', gap: '4px' }}>
            <button
              type="button"
              data-testid={`import-undo-confirm-${batch.id}`}
              onClick={() => {
                setConfirming(false);
                onUndo(batch.id);
              }}
              style={{ ...SMALL_BUTTON, color: FUI_TOKENS.accentVermilion, borderColor: FUI_TOKENS.accentVermilion }}
            >
              DELETE ITS {batch.rows_imported} TRANSACTIONS
            </button>
            <button type="button" onClick={() => setConfirming(false)} style={SMALL_BUTTON}>
              KEEP
            </button>
          </span>
        ) : (
          <button type="button" data-testid={`import-undo-${batch.id}`} onClick={() => setConfirming(true)} style={SMALL_BUTTON}>
            ↶ UNDO THIS IMPORT
          </button>
        )}
      </td>
    </tr>
  );
}

/** 5) Transactions ledger (filter, add / edit / delete), B3 & template imports, past imports with undo. */
export function TransactionsSection({
  assets,
  transactions,
  transactionsLoading,
  txAssetFilter,
  setTxAssetFilter,
  ledgerPanel,
  setLedgerPanel,
  handleLedgerDone,
  handleDeleteTransaction,
  importBatches,
  handleUndoImport,
}: TransactionsSectionProps) {
  return (
    <FuiPanel
      data-testid="portfolio-transactions-section"
      headerProps={{ title: 'TRANSACTIONS // LEDGER & IMPORTS', code: `${transactions.length} ROWS`, accent: 'cyan' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '12px', borderRadius: '0px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px', borderRadius: '0px' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', borderRadius: '0px' }}>
            <span style={{ color: FUI_TOKENS.inkMuted }}>ASSET:</span>
            <select
              data-testid="tx-filter-asset"
              value={txAssetFilter}
              onChange={(e) => setTxAssetFilter(e.target.value)}
              style={INPUT_STYLE}
            >
              <option value="">ALL ASSETS</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.symbol}
                </option>
              ))}
            </select>
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', borderRadius: '0px' }}>
            <button
              type="button"
              data-testid="tx-add-btn"
              onClick={() => setLedgerPanel(ledgerPanel?.kind === 'add' ? null : { kind: 'add' })}
              style={PRIMARY_BUTTON_STYLE}
            >
              + ADD TRANSACTION
            </button>
            <button
              type="button"
              data-testid="tx-import-b3-btn"
              onClick={() =>
                setLedgerPanel(ledgerPanel?.kind === 'import' && ledgerPanel.source === 'b3' ? null : { kind: 'import', source: 'b3' })
              }
              style={BUTTON_STYLE}
            >
              IMPORT B3 FILE
            </button>
            <button
              type="button"
              data-testid="tx-import-template-btn"
              onClick={() =>
                setLedgerPanel(
                  ledgerPanel?.kind === 'import' && ledgerPanel.source === 'template' ? null : { kind: 'import', source: 'template' },
                )
              }
              style={BUTTON_STYLE}
            >
              IMPORT TEMPLATE
            </button>
            <DownloadTemplateLink testId="tx-template-download" />
          </div>
        </div>

        {ledgerPanel?.kind === 'add' && (
          <TransactionForm
            assets={assets}
            defaultAssetId={txAssetFilter || undefined}
            onDone={handleLedgerDone}
            onCancel={() => setLedgerPanel(null)}
          />
        )}
        {ledgerPanel?.kind === 'edit' && (
          <TransactionForm
            key={ledgerPanel.transaction.id}
            assets={assets}
            editing={ledgerPanel.transaction}
            onDone={handleLedgerDone}
            onCancel={() => setLedgerPanel(null)}
          />
        )}
        {ledgerPanel?.kind === 'import' && (
          <ImportPanel key={ledgerPanel.source} source={ledgerPanel.source} onClose={() => setLedgerPanel(null)} />
        )}

        <div style={{ maxHeight: '420px', overflow: 'auto', border: `1px solid ${FUI_TOKENS.borderHairline}`, borderRadius: '0px' }}>
          <table data-testid="transactions-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ color: FUI_TOKENS.inkMuted }}>
                {['DATE', 'ASSET', 'KIND', 'QTY', 'PRICE', 'FEES', 'TOTAL', 'BROKER', 'SOURCE', ''].map((h, i) => (
                  <th key={`${h}-${i}`} style={{ ...CELL, textAlign: i >= 3 && i <= 6 ? 'right' : 'left', fontWeight: 600 }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {transactions.length === 0 && (
                <tr>
                  <td colSpan={10} style={{ ...CELL, color: FUI_TOKENS.inkMuted }}>
                    {transactionsLoading ? 'LOADING LEDGER…' : 'NO TRANSACTIONS YET'}
                  </td>
                </tr>
              )}
              {transactions.map((tx) => (
                <TransactionRow
                  key={tx.id}
                  tx={tx}
                  onEdit={(t) => setLedgerPanel({ kind: 'edit', transaction: t })}
                  onDelete={(id) => void handleDeleteTransaction(id)}
                />
              ))}
            </tbody>
          </table>
        </div>

        <div data-testid="import-batches" style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderRadius: '0px' }}>
          <strong>PAST IMPORTS ({importBatches.length})</strong>
          {importBatches.length === 0 ? (
            <span style={{ color: FUI_TOKENS.inkMuted }}>NO IMPORTS YET. FILES ARE NEVER STORED, ONLY THE TRANSACTIONS.</span>
          ) : (
            <div style={{ overflowX: 'auto', border: `1px solid ${FUI_TOKENS.borderHairline}`, borderRadius: '0px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>
                  {importBatches.map((batch) => (
                    <ImportBatchRow key={batch.id} batch={batch} onUndo={(id) => void handleUndoImport(id)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </FuiPanel>
  );
}
