/** Small pure helpers of the generator wizard (no React, no canvas). */
import type { GameAnimationsPatch } from '../../../companion';
import { NAME_MAX_CHARS } from '../sheetFile';
import { GENERATED_ANIMATIONS } from './frames';

export type WizardStep = 1 | 2 | 3 | 4;

export const WIZARD_STEPS: ReadonlyArray<{ step: WizardStep; label: string }> = [
  { step: 1, label: 'REFERENCE' },
  { step: 2, label: 'PIXELATE' },
  { step: 3, label: 'POSES' },
  { step: 4, label: 'SAVE' },
];

/** Uploads bigger than this are refused before decoding. */
export const UPLOAD_MAX_BYTES = 12 * 1024 * 1024;
export const PROMPT_MAX_CHARS = 600;

/** `image/png` / `image/jpeg` from the file's first bytes, `null` for anything else. */
export function sniffImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return null;
}

export function dataUrlOf(base64: string, mime: string): string {
  return `data:${mime || 'image/png'};base64,${base64}`;
}

const ARTICLES = new Set(['a', 'an', 'the', 'one', 'some']);

/** A name suggestion from the description: its first few words, title-cased ("" without one). */
export function suggestName(prompt: string): string {
  const words = prompt
    .replace(/[^\p{L}\p{N}\s'-]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 0 && ARTICLES.has(words[0]!.toLowerCase())) words.shift();
  const name = words
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
  return [...name].slice(0, NAME_MAX_CHARS).join('');
}

/** The name's problem, or `null` when it is fine (1 to 60 characters once trimmed). */
export function nameError(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'Name is required.';
  if ([...n].length > NAME_MAX_CHARS) return `Name must be at most ${NAME_MAX_CHARS} characters.`;
  return null;
}

/** The animations part of the create request for a generated sheet. */
export function generatedAnimationsPatch(): GameAnimationsPatch {
  return {
    idle: { frames: GENERATED_ANIMATIONS.idle.frames, fps: GENERATED_ANIMATIONS.idle.fps },
    hurt: { frames: GENERATED_ANIMATIONS.hurt.frames, fps: GENERATED_ANIMATIONS.hurt.fps },
    death: { frames: GENERATED_ANIMATIONS.death.frames, fps: GENERATED_ANIMATIONS.death.fps },
  };
}
