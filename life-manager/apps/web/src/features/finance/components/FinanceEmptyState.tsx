import React, { useState } from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import type { PortfolioAsset } from '../api';
import { BUTTON_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import { ImportPanel } from './ImportPanel';
import { TransactionForm } from './TransactionForm';

type EmptyStatePanel = 'b3' | 'template' | 'transaction' | null;

export interface FinanceEmptyStateProps {
  assets?: PortfolioAsset[];
  /** Where the empty state shows (keeps test ids unique per page). */
  context: 'finance' | 'portfolio' | 'stock-cycle';
  /** The main page also offers its add-asset form. */
  onAddAsset?: () => void;
  message?: string;
}

/**
 * Shown instead of sample data when there are no assets / transactions yet: import a B3 export,
 * import the generic template, or add a transaction by hand (creating its asset on the way).
 */
export function FinanceEmptyState({ assets = [], context, onAddAsset, message }: FinanceEmptyStateProps) {
  const [panel, setPanel] = useState<EmptyStatePanel>(null);
  const [status, setStatus] = useState<string | null>(null);
  const toggle = (next: EmptyStatePanel) => setPanel((prev) => (prev === next ? null : next));
  const done = (msg: string) => {
    setStatus(msg);
    setPanel(null);
  };

  return (
    <section
      data-testid="finance-empty-state"
      data-empty-context={context}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px dashed ${FUI_TOKENS.accentOrange}`,
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        borderRadius: '0px',
      }}
    >
      <strong style={{ fontSize: '14px', color: FUI_TOKENS.inkStark }}>NO ASSETS OR TRANSACTIONS YET</strong>
      <span style={{ color: FUI_TOKENS.inkMuted, lineHeight: 1.5 }}>
        {message ??
          'Bring in your history to see positions, real candles and benchmarks: import the B3 Investor Area exports, fill in the template for anything outside B3 (US stocks, crypto), or add transactions one by one.'}
      </span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', borderRadius: '0px' }}>
        <button
          type="button"
          data-testid="empty-import-b3-btn"
          aria-pressed={panel === 'b3'}
          onClick={() => toggle('b3')}
          style={PRIMARY_BUTTON_STYLE}
        >
          IMPORT B3 FILE
        </button>
        <button
          type="button"
          data-testid="empty-import-template-btn"
          aria-pressed={panel === 'template'}
          onClick={() => toggle('template')}
          style={BUTTON_STYLE}
        >
          IMPORT TEMPLATE
        </button>
        <button
          type="button"
          data-testid="empty-add-transaction-btn"
          aria-pressed={panel === 'transaction'}
          onClick={() => toggle('transaction')}
          style={BUTTON_STYLE}
        >
          ADD TRANSACTION
        </button>
        {onAddAsset && (
          <button type="button" data-testid="empty-add-asset-btn" onClick={onAddAsset} style={BUTTON_STYLE}>
            + ADD ASSET / WATCHLIST
          </button>
        )}
      </div>
      {status && (
        <div data-testid="empty-state-status" style={{ color: FUI_TOKENS.accentPhosphor, borderRadius: '0px' }}>
          [OK]: {status}
        </div>
      )}
      {(panel === 'b3' || panel === 'template') && (
        <ImportPanel key={panel} source={panel} onClose={() => setPanel(null)} onDone={setStatus} />
      )}
      {panel === 'transaction' && (
        <TransactionForm assets={assets} onDone={done} onCancel={() => setPanel(null)} />
      )}
    </section>
  );
}
