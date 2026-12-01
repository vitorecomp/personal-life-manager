import React, { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FUI_TOKENS } from '@hermes/ui';
import {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  TRANSACTION_KINDS,
  TRANSACTION_KIND_LABELS,
  buildTransactionPayload,
  createFinanceAsset,
  createTransaction,
  emptyTransactionForm,
  transactionToFormValues,
  updateTransaction,
  validateTransactionForm,
  type AssetClass,
  type AssetCurrency,
  type PortfolioAsset,
  type PortfolioTransaction,
  type TransactionFormValues,
  type TransactionKind,
} from '../api';
import { invalidateLedgerQueries } from '../financeQueries';
import { BUTTON_STYLE, INPUT_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import {
  EMPTY_FIXED_INCOME,
  FixedIncomeFields,
  fixedIncomePayload,
  type FixedIncomeValues,
} from './FixedIncomeFields';

export const NEW_ASSET_OPTION = '__new__';

export function localIsoDate(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const LABEL_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  fontSize: '12px',
  borderRadius: '0px',
};

export interface TransactionFormProps {
  assets: PortfolioAsset[];
  /** Transaction being edited (PATCH); a new one otherwise (POST). */
  editing?: PortfolioTransaction | null;
  defaultAssetId?: string;
  onDone: (message: string) => void;
  onCancel?: () => void;
}

/**
 * Add / edit one ledger entry. With no assets yet (or "+ NEW ASSET"), it creates the asset first
 * (symbol, name, class, currency and, for bank fixed income, index / rate / dates) since the
 * backend refuses transactions for unknown symbols.
 */
export function TransactionForm({ assets, editing = null, defaultAssetId, onDone, onCancel }: TransactionFormProps) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<TransactionFormValues>(() =>
    editing
      ? transactionToFormValues(editing)
      : emptyTransactionForm(localIsoDate(), defaultAssetId ?? assets[0]?.id ?? NEW_ASSET_OPTION),
  );
  const [newSymbol, setNewSymbol] = useState('');
  const [newName, setNewName] = useState('');
  const [newClass, setNewClass] = useState<AssetClass>('br_equity');
  const [newCurrency, setNewCurrency] = useState<AssetCurrency>('BRL');
  const [fixedIncome, setFixedIncome] = useState<FixedIncomeValues>(EMPTY_FIXED_INCOME);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const creatingAsset = !editing && (values.asset_id === NEW_ASSET_OPTION || assets.length === 0);
  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === values.asset_id) ?? null,
    [assets, values.asset_id],
  );
  const currencyLabel = creatingAsset ? newCurrency : selectedAsset?.currency ?? 'BRL';
  const set = (patch: Partial<TransactionFormValues>) => setValues((prev) => ({ ...prev, ...patch }));
  const isSplitLike = values.kind === 'split' || values.kind === 'bonus';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (creatingAsset && !newSymbol.trim()) {
      setError('Type the new asset symbol (e.g. PETR4, VOO, BTC, TESOURO IPCA+ 2029).');
      return;
    }
    const reason = validateTransactionForm(values, { requireAsset: !creatingAsset });
    if (reason) {
      setError(reason);
      return;
    }
    setSaving(true);
    try {
      let asset: Pick<PortfolioAsset, 'id' | 'symbol' | 'currency'> | null = selectedAsset;
      if (creatingAsset) {
        const symbol = newSymbol.trim().toUpperCase();
        asset = await createFinanceAsset({
          symbol,
          name: newName.trim() || symbol,
          asset_class: newClass,
          currency: newCurrency,
          in_portfolio: true,
          quantity: '0',
          avg_cost_cents: 0,
          current_price_cents: 0,
          ...(newClass === 'br_fixed_income' ? fixedIncomePayload(fixedIncome) : {}),
        });
      }
      const payload = buildTransactionPayload(values, asset);
      if (editing) {
        await updateTransaction(editing.id, payload, assets);
      } else {
        await createTransaction(payload, assets);
      }
      invalidateLedgerQueries(queryClient);
      onDone(
        `${editing ? 'UPDATED' : 'ADDED'} ${TRANSACTION_KIND_LABELS[values.kind]} ${asset?.symbol ?? ''} ON ${values.trade_date}`.trim(),
      );
    } catch (err: any) {
      setError(String(err?.message || 'Could not save the transaction.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      data-testid="transaction-form"
      onSubmit={(e) => void handleSubmit(e)}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
        gap: '10px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.accentOrange}`,
        borderRadius: '0px',
      }}
    >
      <div style={{ gridColumn: '1 / -1', fontSize: '12px', fontWeight: 700, borderRadius: '0px' }}>
        {editing ? `EDIT TRANSACTION // ${editing.symbol}` : 'ADD TRANSACTION // LEDGER'}
      </div>

      <label style={LABEL_STYLE}>
        <span>ASSET</span>
        <select
          data-testid="tx-asset-select"
          value={creatingAsset ? NEW_ASSET_OPTION : values.asset_id}
          disabled={Boolean(editing)}
          onChange={(e) => set({ asset_id: e.target.value })}
          style={INPUT_STYLE}
        >
          {assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.symbol} — {a.name}
            </option>
          ))}
          <option value={NEW_ASSET_OPTION}>+ NEW ASSET…</option>
        </select>
      </label>

      {creatingAsset && (
        <>
          <label style={LABEL_STYLE}>
            <span>NEW SYMBOL</span>
            <input
              type="text"
              data-testid="tx-new-symbol-input"
              value={newSymbol}
              placeholder="PETR4 / VOO / BTC"
              onChange={(e) => setNewSymbol(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={LABEL_STYLE}>
            <span>NAME</span>
            <input
              type="text"
              data-testid="tx-new-name-input"
              value={newName}
              placeholder="Petrobras PN"
              onChange={(e) => setNewName(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={LABEL_STYLE}>
            <span>CLASS</span>
            <select
              data-testid="tx-new-class-select"
              value={newClass}
              onChange={(e) => setNewClass(e.target.value as AssetClass)}
              style={INPUT_STYLE}
            >
              {ASSET_CLASSES.map((cls) => (
                <option key={cls} value={cls}>
                  {ASSET_CLASS_LABELS[cls]}
                </option>
              ))}
            </select>
          </label>
          <label style={LABEL_STYLE}>
            <span>CURRENCY</span>
            <select
              data-testid="tx-new-currency-select"
              value={newCurrency}
              onChange={(e) => setNewCurrency(e.target.value as AssetCurrency)}
              style={INPUT_STYLE}
            >
              <option value="BRL">BRL</option>
              <option value="USD">USD</option>
            </select>
          </label>
          {newClass === 'br_fixed_income' && (
            <FixedIncomeFields values={fixedIncome} onChange={setFixedIncome} testIdPrefix="tx" />
          )}
        </>
      )}

      <label style={LABEL_STYLE}>
        <span>KIND</span>
        <select
          data-testid="tx-kind-select"
          value={values.kind}
          onChange={(e) => set({ kind: e.target.value as TransactionKind })}
          style={INPUT_STYLE}
        >
          {TRANSACTION_KINDS.map((k) => (
            <option key={k} value={k}>
              {TRANSACTION_KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </label>
      <label style={LABEL_STYLE}>
        <span>TRADE DATE</span>
        <input
          type="date"
          data-testid="tx-date-input"
          value={values.trade_date}
          onChange={(e) => set({ trade_date: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={LABEL_STYLE}>
        <span>{isSplitLike ? 'SHARES ADDED' : 'QUANTITY'}</span>
        <input
          type="text"
          inputMode="decimal"
          data-testid="tx-quantity-input"
          value={values.quantity}
          onChange={(e) => set({ quantity: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      {isSplitLike && (
        <label style={LABEL_STYLE}>
          <span>OR RATIO (E.G. 2 = 2:1)</span>
          <input
            type="text"
            inputMode="decimal"
            data-testid="tx-ratio-input"
            value={values.split_ratio}
            onChange={(e) => set({ split_ratio: e.target.value })}
            style={INPUT_STYLE}
          />
        </label>
      )}
      <label style={LABEL_STYLE}>
        <span>UNIT PRICE ({currencyLabel})</span>
        <input
          type="text"
          inputMode="decimal"
          data-testid="tx-price-input"
          value={values.price}
          placeholder={values.kind === 'buy' || values.kind === 'sell' ? 'required' : 'optional'}
          onChange={(e) => set({ price: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={LABEL_STYLE}>
        <span>FEES ({currencyLabel})</span>
        <input
          type="text"
          inputMode="decimal"
          data-testid="tx-fees-input"
          value={values.fees}
          onChange={(e) => set({ fees: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={LABEL_STYLE}>
        <span>TOTAL ({currencyLabel}, OPTIONAL)</span>
        <input
          type="text"
          inputMode="decimal"
          data-testid="tx-total-input"
          value={values.total}
          onChange={(e) => set({ total: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={LABEL_STYLE}>
        <span>BROKER</span>
        <input
          type="text"
          data-testid="tx-broker-input"
          value={values.broker}
          onChange={(e) => set({ broker: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>
      <label style={{ ...LABEL_STYLE, gridColumn: '1 / -1' }}>
        <span>NOTES</span>
        <input
          type="text"
          data-testid="tx-notes-input"
          value={values.notes}
          onChange={(e) => set({ notes: e.target.value })}
          style={INPUT_STYLE}
        />
      </label>

      {error && (
        <div
          role="alert"
          data-testid="tx-form-error"
          style={{ gridColumn: '1 / -1', color: FUI_TOKENS.accentVermilion, fontSize: '12px', borderRadius: '0px' }}
        >
          {error}
        </div>
      )}

      <div style={{ gridColumn: '1 / -1', display: 'flex', gap: '8px', borderRadius: '0px' }}>
        <button type="submit" data-testid="tx-submit-btn" disabled={saving} style={PRIMARY_BUTTON_STYLE}>
          {saving ? 'SAVING…' : editing ? 'UPDATE TRANSACTION' : 'SAVE TRANSACTION'}
        </button>
        {onCancel && (
          <button type="button" data-testid="tx-cancel-btn" onClick={onCancel} style={BUTTON_STYLE}>
            CANCEL
          </button>
        )}
      </div>
    </form>
  );
}
