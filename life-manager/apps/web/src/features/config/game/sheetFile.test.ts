import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  checkSheet,
  clampAnimationsToColumns,
  DEFAULT_ANIMATION_FORM,
  hasErrors,
  readPngSize,
  SHEET_MAX_BYTES,
  validateAssetForm,
} from './sheetFile';

/** Just enough PNG for the header checks: signature + IHDR (no image data). */
export function fakePng(width: number, height: number, padTo = 0): Uint8Array {
  const bytes = new Uint8Array(Math.max(33, padTo));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}

describe('sprite sheet checks (client-side, mirrors the API)', () => {
  it('reads the size from the IHDR header and rejects non-PNG bytes', () => {
    expect(readPngSize(fakePng(128, 96))).toEqual({ width: 128, height: 96 });
    expect(readPngSize(new TextEncoder().encode('GIF89a not a png at all, really'))).toBeNull();
    expect(readPngSize(new Uint8Array(4))).toBeNull();
  });

  it('accepts 32×32 frames in 3 rows and explains every rejection', () => {
    expect(checkSheet(fakePng(128, 96))).toEqual({ ok: true, width: 128, height: 96, columns: 4 });
    expect(checkSheet(fakePng(32, 96))).toMatchObject({ ok: true, columns: 1 });
    expect(checkSheet(fakePng(128, 64))).toMatchObject({ ok: false, error: expect.stringContaining('96 px tall') });
    expect(checkSheet(fakePng(100, 96))).toMatchObject({ ok: false, error: expect.stringContaining('multiple of 32') });
    expect(checkSheet(fakePng(1056, 96))).toMatchObject({ ok: false, error: expect.stringContaining('at most 32 frames') });
    expect(checkSheet(fakePng(128, 96, SHEET_MAX_BYTES + 1))).toMatchObject({ ok: false, error: expect.stringContaining('256 KB') });
    expect(checkSheet(new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, error: expect.stringContaining('Not a PNG') });
  });

  it('validates name, sheet and per-animation frames / fps', () => {
    const ok = validateAssetForm({ name: 'Bat', animations: DEFAULT_ANIMATION_FORM, columns: 4, sheetRequired: true });
    expect(hasErrors(ok)).toBe(false);

    const missing = validateAssetForm({ name: '  ', animations: DEFAULT_ANIMATION_FORM, columns: null, sheetRequired: true });
    expect(missing.name).toMatch(/required/);
    expect(missing.sheet).toMatch(/Choose a PNG/);

    const long = validateAssetForm({ name: 'x'.repeat(61), animations: DEFAULT_ANIMATION_FORM, columns: 4, sheetRequired: false });
    expect(long.name).toMatch(/60/);

    const tooWide = validateAssetForm({
      name: 'Bat',
      animations: { ...DEFAULT_ANIMATION_FORM, idle: { frames: 6, fps: 6 } },
      columns: 4,
      sheetRequired: true,
    });
    expect(tooWide.animations?.idle).toMatch(/only 4 frames wide/);

    const badFps = validateAssetForm({
      name: 'Bat',
      animations: { ...DEFAULT_ANIMATION_FORM, death: { frames: 2, fps: 31 } },
      columns: 4,
      sheetRequired: true,
    });
    expect(badFps.animations?.death).toMatch(/fps must be 1 to 30/);

    // Editing without a new sheet: no sheet needed.
    expect(validateAssetForm({ name: 'Bat', animations: DEFAULT_ANIMATION_FORM, columns: 4, sheetRequired: false }).sheet).toBeUndefined();
  });

  it('clamps frame counts to a narrower sheet and encodes bytes as base64', () => {
    const clamped = clampAnimationsToColumns(DEFAULT_ANIMATION_FORM, 2);
    expect(clamped).toEqual({ idle: { frames: 2, fps: 6 }, hurt: { frames: 2, fps: 8 }, death: { frames: 2, fps: 8 } });
    expect(bytesToBase64(new Uint8Array([72, 105]))).toBe('SGk=');
  });
});
