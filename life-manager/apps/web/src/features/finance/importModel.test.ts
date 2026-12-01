import { describe, expect, it } from 'vitest';
import {
  INITIAL_IMPORT_STATE,
  buildImportRequest,
  canCommitImport,
  changedOverrides,
  formatImportKind,
  importReducer,
  normalizeImportBatch,
  normalizeImportResult,
  readFileAsBase64,
  type ImportState,
} from './importModel';

const DRY_RUN = {
  dry_run: true,
  rows: [
    { row: 2, date: '2025-03-10', kind: 'buy', ticker: 'PETR4', quantity: '100', price_cents: 3850, total_cents: 385000, status: 'new' },
    { row: 3, date: '2025-03-11', kind: 'buy', ticker: 'BOVA11', quantity: '10', price_cents: 12000, total_cents: 120000, status: 'new' },
    { row: 4, date: '2025-03-12', kind: 'buy', ticker: 'PETR4', quantity: '100', price_cents: 3850, total_cents: 385000, status: 'duplicate' },
    { row: 5, date: '2025-03-15', kind: '', ticker: 'PETR4', quantity: '100', status: 'skipped', reason: 'Transferência - Liquidação duplicates trades' },
    { row: 6, date: '', kind: '', ticker: '', quantity: '', status: 'error', reason: 'unreadable date' },
  ],
  new_assets: [
    { ticker: 'bova11', asset_class: 'global_etf', currency: 'BRL' },
    { ticker: 'PETR4', asset_class: 'br_equity', currency: 'BRL' },
  ],
  totals: { new: 2, duplicate: 1, skipped: 1, error: 1 },
};

function previewState(): ImportState {
  let state = importReducer(INITIAL_IMPORT_STATE, { type: 'file_reading', filename: 'negociacao.xlsx' });
  state = importReducer(state, { type: 'file_loaded', filename: 'negociacao.xlsx', contentBase64: 'UEsDBA==' });
  return importReducer(state, { type: 'preview_loaded', result: normalizeImportResult(DRY_RUN) });
}

describe('importModel — dry run → preview → confirm', () => {
  it('normalizes the dry-run response (tickers upper-cased, totals counted when missing)', () => {
    const res = normalizeImportResult(DRY_RUN);
    expect(res.dry_run).toBe(true);
    expect(res.rows).toHaveLength(5);
    expect(res.rows[3]!.reason).toMatch(/duplicates trades/);
    expect(res.rows[4]!.status).toBe('error');
    expect(res.new_assets[0]).toEqual({ ticker: 'BOVA11', asset_class: 'global_etf', currency: 'BRL' });
    const counted = normalizeImportResult({ rows: DRY_RUN.rows }, false);
    expect(counted.totals).toEqual({ new: 2, duplicate: 1, skipped: 1, error: 1 });
    expect(counted.dry_run).toBe(false);
    expect(normalizeImportResult({ batch_id: 'b-1', rows: [] }).batch_id).toBe('b-1');
  });

  it('walks the phases and starts the choices from the backend guesses', () => {
    let state = importReducer(INITIAL_IMPORT_STATE, { type: 'file_reading', filename: 'a.csv' });
    expect(state.phase).toBe('reading');
    state = importReducer(state, { type: 'file_loaded', filename: 'a.csv', contentBase64: 'abc' });
    expect(state.phase).toBe('previewing');
    expect(canCommitImport(state)).toBe(false);
    state = previewState();
    expect(state.phase).toBe('preview');
    expect(state.choices.BOVA11).toEqual({ asset_class: 'global_etf', currency: 'BRL' });
    expect(canCommitImport(state)).toBe(true);
    // No changes yet: the commit sends no overrides
    expect(buildImportRequest(state, false)).toEqual({
      filename: 'negociacao.xlsx',
      content_base64: 'UEsDBA==',
      dry_run: false,
    });
  });

  it('sends only the class / currency overrides that differ from the guess', () => {
    let state = previewState();
    state = importReducer(state, { type: 'choice_changed', ticker: 'BOVA11', asset_class: 'br_equity' });
    state = importReducer(state, { type: 'choice_changed', ticker: 'UNKNOWN', asset_class: 'crypto' }); // ignored
    expect(changedOverrides(state)).toEqual({ BOVA11: { asset_class: 'br_equity', currency: 'BRL' } });
    state = importReducer(state, { type: 'choice_changed', ticker: 'PETR4', currency: 'USD' });
    state = importReducer(state, { type: 'choice_changed', ticker: 'PETR4', currency: 'BRL' }); // back to the guess
    expect(buildImportRequest(state, false)).toEqual({
      filename: 'negociacao.xlsx',
      content_base64: 'UEsDBA==',
      dry_run: false,
      overrides: { BOVA11: { asset_class: 'br_equity', currency: 'BRL' } },
    });
  });

  it('commits, retries after a failed commit, summarizes and resets', () => {
    let state = importReducer(previewState(), { type: 'commit_started' });
    expect(state.phase).toBe('committing');
    expect(canCommitImport(state)).toBe(false);
    state = importReducer(state, { type: 'failed', message: 'HTTP 500' });
    expect(state.phase).toBe('preview');
    expect(state.error).toBe('HTTP 500');
    expect(canCommitImport(state)).toBe(true);
    state = importReducer(state, { type: 'commit_started' });
    state = importReducer(state, {
      type: 'committed',
      result: normalizeImportResult({ ...DRY_RUN, dry_run: false, batch_id: 'b-42' }),
    });
    expect(state.phase).toBe('done');
    expect(state.summary?.batch_id).toBe('b-42');
    expect(importReducer(state, { type: 'reset' })).toEqual(INITIAL_IMPORT_STATE);
  });

  it('a failure before any preview is an error; nothing to confirm without new rows', () => {
    let state = importReducer(INITIAL_IMPORT_STATE, { type: 'file_loaded', filename: 'x.csv', contentBase64: 'eA==' });
    state = importReducer(state, { type: 'failed', message: 'unsupported file' });
    expect(state.phase).toBe('error');
    expect(buildImportRequest(INITIAL_IMPORT_STATE, true)).toBeNull();
    const onlyDuplicates = importReducer(
      importReducer(INITIAL_IMPORT_STATE, { type: 'file_loaded', filename: 'x.csv', contentBase64: 'eA==' }),
      { type: 'preview_loaded', result: normalizeImportResult({ rows: [DRY_RUN.rows[2]] }) },
    );
    expect(canCommitImport(onlyDuplicates)).toBe(false);
  });

  it('reads a file as base64 without the data: prefix', async () => {
    const file = new File(['date;kind\n'], 'template.csv', { type: 'text/csv' });
    expect(await readFileAsBase64(file)).toBe(btoa('date;kind\n'));
  });

  it('normalizes import batches and labels their kind', () => {
    expect(
      normalizeImportBatch({ id: 'b1', filename: 'mov.xlsx', kind: 'b3_movimentacao', rows_total: '12', rows_imported: 9, rows_duplicate: 2, rows_skipped: 1, created_at: '2025-12-01T10:00:00Z' }),
    ).toEqual({
      id: 'b1',
      filename: 'mov.xlsx',
      kind: 'b3_movimentacao',
      rows_total: 12,
      rows_imported: 9,
      rows_duplicate: 2,
      rows_skipped: 1,
      created_at: '2025-12-01T10:00:00Z',
    });
    expect(formatImportKind('b3_negociacao')).toBe('B3 NEGOCIAÇÃO');
    expect(formatImportKind('template')).toBe('TEMPLATE');
    expect(formatImportKind('')).toBe('—');
  });
});
