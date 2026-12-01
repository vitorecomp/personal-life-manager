/**
 * Import flow of the transactions ledger (B3 "Negociação"/"Movimentação" exports and the generic
 * template): file → dry-run preview (statuses, new assets with editable class/currency) → confirm →
 * summary. The state machine and the request/response shapes are pure so they can be tested alone.
 */
import {
  normalizeAssetClass,
  normalizeAssetCurrency,
  safeFiniteNumber,
  type AssetClass,
  type AssetCurrency,
} from './financeModel';

export type ImportRowStatus = 'new' | 'duplicate' | 'skipped' | 'error';

export interface ImportRow {
  row: number;
  date: string;
  kind: string;
  ticker: string;
  quantity: string;
  price_cents: number | null;
  total_cents: number | null;
  status: ImportRowStatus;
  reason: string | null;
}

export interface ImportNewAsset {
  ticker: string;
  asset_class: AssetClass;
  currency: AssetCurrency;
}

export interface ImportTotals {
  new: number;
  duplicate: number;
  skipped: number;
  error: number;
}

export interface ImportResult {
  batch_id: string | null;
  dry_run: boolean;
  rows: ImportRow[];
  new_assets: ImportNewAsset[];
  totals: ImportTotals;
}

export interface ImportOverride {
  asset_class: AssetClass;
  currency: AssetCurrency;
}

export interface ImportRequestBody {
  filename: string;
  content_base64: string;
  dry_run: boolean;
  overrides?: Record<string, ImportOverride>;
}

/** What the person is importing (only changes the hints and the accepted file types). */
export type ImportSourceKind = 'b3' | 'template';

export type ImportPhase = 'idle' | 'reading' | 'previewing' | 'preview' | 'committing' | 'done' | 'error';

export interface ImportState {
  phase: ImportPhase;
  filename: string | null;
  contentBase64: string | null;
  preview: ImportResult | null;
  /** Class/currency chosen per new ticker (starts as the backend's guess). */
  choices: Record<string, ImportOverride>;
  summary: ImportResult | null;
  error: string | null;
}

export const INITIAL_IMPORT_STATE: ImportState = {
  phase: 'idle',
  filename: null,
  contentBase64: null,
  preview: null,
  choices: {},
  summary: null,
  error: null,
};

export type ImportAction =
  | { type: 'file_reading'; filename: string }
  | { type: 'file_loaded'; filename: string; contentBase64: string }
  | { type: 'preview_loaded'; result: ImportResult }
  | { type: 'choice_changed'; ticker: string; asset_class?: AssetClass; currency?: AssetCurrency }
  | { type: 'commit_started' }
  | { type: 'committed'; result: ImportResult }
  | { type: 'failed'; message: string }
  | { type: 'reset' };

function normalizeStatus(raw: unknown): ImportRowStatus {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'new' || s === 'duplicate' || s === 'skipped' || s === 'error') return s;
  if (s === 'imported' || s === 'ok') return 'new';
  if (s === 'dup') return 'duplicate';
  if (s === 'skip') return 'skipped';
  return 'error';
}

function nullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = safeFiniteNumber(value, Number.NaN);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export function normalizeImportResult(raw: any, dryRunFallback = true): ImportResult {
  const payload = raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
  const rawRows: any[] = Array.isArray(payload?.rows) ? payload.rows : [];
  const rows: ImportRow[] = rawRows
    .filter((r) => r && typeof r === 'object')
    .map((r, idx) => ({
      row: Math.round(safeFiniteNumber(r.row ?? r.line, idx + 1)),
      date: String(r.date ?? r.trade_date ?? '').slice(0, 10),
      kind: String(r.kind ?? '').trim().toLowerCase(),
      ticker: String(r.ticker ?? r.symbol ?? '').trim().toUpperCase(),
      quantity: String(r.quantity ?? ''),
      price_cents: nullableInt(r.price_cents),
      total_cents: nullableInt(r.total_cents),
      status: normalizeStatus(r.status),
      reason: r.reason ? String(r.reason) : null,
    }));
  const rawAssets: any[] = Array.isArray(payload?.new_assets) ? payload.new_assets : [];
  const new_assets: ImportNewAsset[] = rawAssets
    .filter((a) => a && (a.ticker || a.symbol))
    .map((a) => ({
      ticker: String(a.ticker ?? a.symbol).trim().toUpperCase(),
      asset_class: normalizeAssetClass(a.asset_class),
      currency: normalizeAssetCurrency(a.currency),
    }));
  const count = (status: ImportRowStatus) => rows.filter((r) => r.status === status).length;
  const t = payload?.totals ?? {};
  return {
    batch_id: payload?.batch_id ? String(payload.batch_id) : null,
    dry_run: typeof payload?.dry_run === 'boolean' ? payload.dry_run : dryRunFallback,
    rows,
    new_assets,
    totals: {
      new: Math.round(safeFiniteNumber(t.new, count('new'))),
      duplicate: Math.round(safeFiniteNumber(t.duplicate, count('duplicate'))),
      skipped: Math.round(safeFiniteNumber(t.skipped, count('skipped'))),
      error: Math.round(safeFiniteNumber(t.error, count('error'))),
    },
  };
}

export function importReducer(state: ImportState, action: ImportAction): ImportState {
  switch (action.type) {
    case 'file_reading':
      return { ...INITIAL_IMPORT_STATE, phase: 'reading', filename: action.filename };
    case 'file_loaded':
      return {
        ...INITIAL_IMPORT_STATE,
        phase: 'previewing',
        filename: action.filename,
        contentBase64: action.contentBase64,
      };
    case 'preview_loaded': {
      const choices: Record<string, ImportOverride> = {};
      for (const a of action.result.new_assets) {
        choices[a.ticker] = { asset_class: a.asset_class, currency: a.currency };
      }
      return { ...state, phase: 'preview', preview: action.result, choices, error: null };
    }
    case 'choice_changed': {
      if (state.phase !== 'preview') return state;
      const current = state.choices[action.ticker];
      if (!current) return state;
      return {
        ...state,
        choices: {
          ...state.choices,
          [action.ticker]: {
            asset_class: action.asset_class ?? current.asset_class,
            currency: action.currency ?? current.currency,
          },
        },
      };
    }
    case 'commit_started':
      return state.phase === 'preview' ? { ...state, phase: 'committing', error: null } : state;
    case 'committed':
      return { ...state, phase: 'done', summary: action.result, error: null };
    case 'failed':
      // A failed commit goes back to the preview (the person can retry); anything else is an error.
      return state.preview && (state.phase === 'committing' || state.phase === 'preview')
        ? { ...state, phase: 'preview', error: action.message }
        : { ...state, phase: 'error', error: action.message };
    case 'reset':
      return INITIAL_IMPORT_STATE;
    default:
      return state;
  }
}

/** Only the tickers whose class or currency differs from the backend's guess. */
export function changedOverrides(state: ImportState): Record<string, ImportOverride> {
  const out: Record<string, ImportOverride> = {};
  for (const guess of state.preview?.new_assets ?? []) {
    const choice = state.choices[guess.ticker];
    if (!choice) continue;
    if (choice.asset_class !== guess.asset_class || choice.currency !== guess.currency) {
      out[guess.ticker] = choice;
    }
  }
  return out;
}

export function buildImportRequest(state: ImportState, dryRun: boolean): ImportRequestBody | null {
  if (!state.filename || !state.contentBase64) return null;
  const overrides = changedOverrides(state);
  return {
    filename: state.filename,
    content_base64: state.contentBase64,
    dry_run: dryRun,
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
  };
}

/** Confirm is possible once a preview has at least one new row and nothing is in flight. */
export function canCommitImport(state: ImportState): boolean {
  return state.phase === 'preview' && (state.preview?.totals.new ?? 0) > 0;
}

export const IMPORT_ACCEPT: Record<ImportSourceKind, string> = {
  b3: '.xlsx,.csv',
  template: '.csv,.xlsx',
};

/** Base64 of a file's bytes (no `data:` prefix). */
export function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export interface ImportBatch {
  id: string;
  filename: string;
  kind: string;
  rows_total: number;
  rows_imported: number;
  rows_duplicate: number;
  rows_skipped: number;
  created_at: string;
}

export function normalizeImportBatch(raw: any): ImportBatch {
  const n = (v: unknown) => Math.max(0, Math.round(safeFiniteNumber(v, 0)));
  return {
    id: String(raw?.id ?? raw?.batch_id ?? ''),
    filename: String(raw?.filename ?? ''),
    kind: String(raw?.kind ?? ''),
    rows_total: n(raw?.rows_total),
    rows_imported: n(raw?.rows_imported),
    rows_duplicate: n(raw?.rows_duplicate),
    rows_skipped: n(raw?.rows_skipped),
    created_at: String(raw?.created_at ?? ''),
  };
}

export function formatImportKind(kind: string): string {
  const s = kind.trim().toLowerCase();
  if (s === 'b3_negociacao') return 'B3 NEGOCIAÇÃO';
  if (s === 'b3_movimentacao') return 'B3 MOVIMENTAÇÃO';
  if (s === 'template') return 'TEMPLATE';
  if (s === 'csv') return 'CSV';
  return s ? s.toUpperCase() : '—';
}
