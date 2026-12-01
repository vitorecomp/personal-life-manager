/**
 * Mouth movement from streamed answer text. The avatar runtime's text lip sync reads kana
 * (`speakKana`), while the answers are mostly Latin script: each vowel becomes its kana
 * (a→あ, i→い, u→う, e→え, o→お; accents dropped, so "ação" → あお), kana pass through (katakana as
 * hiragana), sentence punctuation becomes a short pause (、) and everything else is skipped.
 *
 * The stream can deliver a whole paragraph at once, so a feeder speaks at most `maxMoras` per
 * `intervalMs` tick and drops the rest: the mouth keeps pace with the text instead of lagging behind.
 */

const VOWEL_KANA: Readonly<Record<string, string>> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' };
const PAUSE = '、';
const PAUSE_CHARS = new Set(['.', ',', '!', '?', ';', ':', '…', '。', '、', '！', '？', '\n']);

/** Kana for the vowels (and pauses) of `text`; at most `maxMoras` characters when given. */
export function textToKana(text: string, maxMoras = Number.POSITIVE_INFINITY): string {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let out = '';
  let count = 0;
  for (const ch of normalized) {
    if (count >= maxMoras) break;
    let kana: string | null = null;
    const code = ch.codePointAt(0) ?? 0;
    if (VOWEL_KANA[ch]) kana = VOWEL_KANA[ch]!;
    else if (code >= 0x3041 && code <= 0x3096) kana = ch;
    else if (code >= 0x30a1 && code <= 0x30f6) kana = String.fromCodePoint(code - 0x60);
    else if (PAUSE_CHARS.has(ch)) kana = out.length > 0 && !out.endsWith(PAUSE) ? PAUSE : null;
    if (kana) {
      out += kana;
      count += 1;
    }
  }
  return out;
}

/** Moras per second handed to `speakKana` (the runtime clamps it to 4..12; its default is ~7). */
export const LIP_SYNC_SPEED = 7;
export const LIP_SYNC_INTERVAL_MS = 700;
/** About one interval of speech at `LIP_SYNC_SPEED`. */
export const LIP_SYNC_MAX_MORAS = Math.round((LIP_SYNC_SPEED * LIP_SYNC_INTERVAL_MS) / 1000);

export interface LipSyncFeeder {
  /** Text that arrived since the last call. */
  push(delta: string): void;
  /** Speak what is pending (called every `LIP_SYNC_INTERVAL_MS`); returns the kana spoken. */
  tick(): string;
  /** The stream ended: forget pending text and close the mouth. */
  end(): void;
}

export function createLipSyncFeeder(
  speak: (kana: string, options: { speed: number }) => void,
  stop: () => void,
  maxMoras = LIP_SYNC_MAX_MORAS,
): LipSyncFeeder {
  let pending = '';
  return {
    push(delta) {
      pending += delta;
    },
    tick() {
      if (!pending) return '';
      const kana = textToKana(pending, maxMoras);
      pending = '';
      // Pauses alone would only shut the mouth: skip them and keep the previous line running.
      if (!kana.replaceAll(PAUSE, '')) return '';
      speak(kana, { speed: LIP_SYNC_SPEED });
      return kana;
    },
    end() {
      pending = '';
      stop();
    },
  };
}
