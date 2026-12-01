import { describe, expect, it, vi } from 'vitest';
import { createLipSyncFeeder, LIP_SYNC_MAX_MORAS, LIP_SYNC_SPEED, textToKana } from './lipSync';

describe('lip sync: text vowels to kana', () => {
  it('maps a, i, u, e, o to あいうえお and skips consonants', () => {
    expect(textToKana('aiueo')).toBe('あいうえお');
    expect(textToKana('Hello world')).toBe('えおお');
    expect(textToKana('xyz 123')).toBe('');
  });

  it('drops accents (Portuguese answers) and lowercases', () => {
    expect(textToKana('Ação É')).toBe('ああおえ');
    expect(textToKana('você está')).toBe('おええあ');
  });

  it('keeps kana (katakana as hiragana) and turns sentence punctuation into one pause', () => {
    expect(textToKana('こんにちは')).toBe('こんにちは');
    expect(textToKana('テスト')).toBe('てすと');
    expect(textToKana('Ok. Go!')).toBe('お、お、');
    expect(textToKana('...a')).toBe('あ');
    expect(textToKana('a... b')).toBe('あ、');
  });

  it('caps the moras', () => {
    expect(textToKana('aeiouaeiou', 4)).toBe('あえいお');
  });
});

describe('lip sync: the feeder throttles the stream', () => {
  it('speaks at most one interval of kana per tick and drops the rest', () => {
    const speak = vi.fn();
    const stop = vi.fn();
    const feeder = createLipSyncFeeder(speak, stop);
    feeder.push('a long paragraph arrived at once, far more than one tick can say');
    const spoken = feeder.tick();
    expect(spoken.length).toBe(LIP_SYNC_MAX_MORAS);
    expect(speak).toHaveBeenCalledWith(spoken, { speed: LIP_SYNC_SPEED });
    // Nothing pending: the next tick says nothing (the mouth finishes the line, then closes).
    expect(feeder.tick()).toBe('');
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('skips chunks that are only pauses or consonants', () => {
    const speak = vi.fn();
    const feeder = createLipSyncFeeder(speak, vi.fn());
    feeder.push('... ');
    expect(feeder.tick()).toBe('');
    feeder.push('xyz');
    expect(feeder.tick()).toBe('');
    expect(speak).not.toHaveBeenCalled();
  });

  it('end() forgets pending text and closes the mouth', () => {
    const speak = vi.fn();
    const stop = vi.fn();
    const feeder = createLipSyncFeeder(speak, stop);
    feeder.push('banana');
    feeder.end();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(feeder.tick()).toBe('');
    expect(speak).not.toHaveBeenCalled();
  });
});
