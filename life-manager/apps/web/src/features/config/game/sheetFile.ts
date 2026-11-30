/**
 * Client-side checks for a monster sprite sheet, mirroring the game asset API's validation, so
 * the form can explain a bad upload before sending it: a PNG of 32×32 frames in 3 rows (idle,
 * hurt, death) — 96 px tall, a whole number of frames wide (1 to 32), at most 256 KB.
 */
import type { GameAnimationName, GameAnimationsPatch } from '../../companion';

export const SHEET_FRAME_PX = 32;
export const SHEET_ROWS = 3;
export const SHEET_HEIGHT_PX = SHEET_FRAME_PX * SHEET_ROWS;
export const SHEET_MAX_COLUMNS = 32;
export const SHEET_MAX_BYTES = 256 * 1024;
export const FPS_MIN = 1;
export const FPS_MAX = 30;
export const NAME_MAX_CHARS = 60;

export const ANIMATION_NAMES: readonly GameAnimationName[] = ['idle', 'hurt', 'death'];

export interface AnimationFormValue {
  frames: number;
  fps: number;
}

export type AnimationForm = Record<GameAnimationName, AnimationFormValue>;

/** The contract's defaults: idle 4 frames at 6 fps, hurt 2 at 8, death 4 at 8. */
export const DEFAULT_ANIMATION_FORM: AnimationForm = {
  idle: { frames: 4, fps: 6 },
  hurt: { frames: 2, fps: 8 },
  death: { frames: 4, fps: 8 },
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Width and height from a PNG's IHDR chunk, or `null` when the bytes are not a PNG. */
export function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  const chunkType = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (chunkType !== 'IHDR') return null;
  const readU32 = (at: number) =>
    ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
  const width = readU32(16);
  const height = readU32(20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

export type SheetCheck =
  | { ok: true; width: number; height: number; columns: number }
  | { ok: false; error: string };

export function checkSheet(bytes: Uint8Array): SheetCheck {
  if (bytes.length > SHEET_MAX_BYTES) {
    return {
      ok: false,
      error: `The PNG is ${Math.ceil(bytes.length / 1024)} KB; the limit is ${SHEET_MAX_BYTES / 1024} KB.`,
    };
  }
  const size = readPngSize(bytes);
  if (!size) return { ok: false, error: 'Not a PNG file (missing PNG signature or IHDR header).' };
  const { width, height } = size;
  if (height !== SHEET_HEIGHT_PX) {
    return {
      ok: false,
      error: `The sheet must be ${SHEET_HEIGHT_PX} px tall (3 rows of ${SHEET_FRAME_PX} px frames: idle, hurt, death); this one is ${height} px.`,
    };
  }
  if (width % SHEET_FRAME_PX !== 0) {
    return {
      ok: false,
      error: `The sheet width must be a multiple of ${SHEET_FRAME_PX} px (whole frames); this one is ${width} px.`,
    };
  }
  const columns = width / SHEET_FRAME_PX;
  if (columns > SHEET_MAX_COLUMNS) {
    return {
      ok: false,
      error: `The sheet is ${width} px wide; at most ${SHEET_MAX_COLUMNS} frames (${SHEET_MAX_COLUMNS * SHEET_FRAME_PX} px) are allowed.`,
    };
  }
  return { ok: true, width, height, columns };
}

/** Frame counts no wider than the sheet (used when a new PNG replaces the defaults). */
export function clampAnimationsToColumns(form: AnimationForm, columns: number): AnimationForm {
  const out = { ...form };
  for (const name of ANIMATION_NAMES) {
    out[name] = { ...form[name], frames: Math.max(1, Math.min(form[name].frames, columns)) };
  }
  return out;
}

export interface AssetFormErrors {
  name?: string;
  sheet?: string;
  animations?: Partial<Record<GameAnimationName, string>>;
}

/**
 * Validation errors for the form (empty object = valid). `columns` is the width in frames of
 * the sheet that will be used (the new upload, else the current asset's), `null` if none yet.
 */
export function validateAssetForm(input: {
  name: string;
  animations: AnimationForm;
  columns: number | null;
  sheetRequired: boolean;
  sheetError?: string | null;
}): AssetFormErrors {
  const errors: AssetFormErrors = {};
  const name = input.name.trim();
  if (name.length === 0) errors.name = 'Name is required.';
  else if ([...name].length > NAME_MAX_CHARS) errors.name = `Name must be at most ${NAME_MAX_CHARS} characters.`;

  if (input.sheetError) errors.sheet = input.sheetError;
  else if (input.sheetRequired && input.columns === null) errors.sheet = 'Choose a PNG sprite sheet.';

  const animErrors: Partial<Record<GameAnimationName, string>> = {};
  for (const anim of ANIMATION_NAMES) {
    const { frames, fps } = input.animations[anim];
    if (!Number.isInteger(frames) || frames < 1) {
      animErrors[anim] = `${anim}: frames must be a whole number ≥ 1.`;
    } else if (input.columns !== null && frames > input.columns) {
      animErrors[anim] = `${anim}: ${frames} frames, but the sheet is only ${input.columns} frame${input.columns === 1 ? '' : 's'} wide.`;
    } else if (!Number.isInteger(fps) || fps < FPS_MIN || fps > FPS_MAX) {
      animErrors[anim] = `${anim}: fps must be ${FPS_MIN} to ${FPS_MAX}.`;
    }
  }
  if (Object.keys(animErrors).length > 0) errors.animations = animErrors;
  return errors;
}

export function hasErrors(errors: AssetFormErrors): boolean {
  return Boolean(errors.name || errors.sheet || (errors.animations && Object.keys(errors.animations).length > 0));
}

/** The animations part of a create/update request (rows and loop flags stay the server's). */
export function animationsPatch(form: AnimationForm): GameAnimationsPatch {
  return {
    idle: { frames: form.idle.frames, fps: form.idle.fps },
    hurt: { frames: form.hurt.frames, fps: form.hurt.fps },
    death: { frames: form.death.frames, fps: form.death.fps },
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** A file's bytes (FileReader works in every browser and in jsdom). */
export function readFileBytes(file: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      resolve(result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array());
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsArrayBuffer(file);
  });
}
