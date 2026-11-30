import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../shared/api/http';
import { describeGenerateError, generateImage, NOT_CONFIGURED_MESSAGE } from './api';
import { generatedAnimationsPatch, nameError, sniffImageMime, suggestName } from './model';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/game/generate client', () => {
  it('posts the step as JSON and returns the image', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ png_base64: 'iVBO', mime: 'image/png', step: 'pose', pose: 'hurt', remaining_today: 7 }), {
        status: 200,
      }),
    );
    const res = await generateImage({ step: 'pose', pose: 'hurt', base_png_base64: 'QkFTRQ==' });
    expect(res.remaining_today).toBe(7);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/game/generate');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ step: 'pose', pose: 'hurt', base_png_base64: 'QkFTRQ==' });
  });

  it('treats an answer without an image as an upstream failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ step: 'reference' }), { status: 200 }));
    await expect(generateImage({ step: 'reference', prompt: 'x' })).rejects.toMatchObject({ status: 502 });
  });
});

describe('generator error messages', () => {
  it('503 not_configured: points at NANOBANANA_API and stops further calls', () => {
    const f = describeGenerateError(new ApiError('not_configured', 503, { error: 'not_configured' }));
    expect(f.message).toBe(NOT_CONFIGURED_MESSAGE);
    expect(f.message).toBe('Nano Banana is not configured: set NANOBANANA_API in .env');
    expect(f.fatal).toBe(true);
  });

  it('429: daily limit, fatal', () => {
    const f = describeGenerateError(new ApiError('rate_limited', 429, { error: 'rate_limited', message: '60 per day' }));
    expect(f.message).toMatch(/Daily generation limit reached: 60 per day/);
    expect(f.fatal).toBe(true);
  });

  it('502: shows the provider message, can be retried', () => {
    const f = describeGenerateError(new ApiError('upstream', 502, { error: 'upstream', message: 'model overloaded' }));
    expect(f.message).toBe('The image model failed: model overloaded');
    expect(f.fatal).toBe(false);
  });

  it('400 and network errors pass their message through', () => {
    expect(describeGenerateError(new ApiError('bad_request', 400, { error: 'bad_request', message: 'prompt is empty' })).message).toBe(
      'prompt is empty',
    );
    expect(describeGenerateError(new TypeError('Failed to fetch')).message).toBe('Failed to fetch');
    expect(describeGenerateError('??').message).toBe('Generation failed');
  });
});

describe('generator helpers', () => {
  it('recognises PNG and JPEG uploads by their bytes', () => {
    expect(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38]))).toBeNull();
  });

  it('suggests a name from the description and validates it', () => {
    expect(suggestName('a grumpy moss golem with glowing eyes')).toBe('Grumpy Moss Golem');
    expect(suggestName('  The FIRE-imp!  ')).toBe('Fire-imp');
    expect(suggestName('')).toBe('');
    expect(nameError('')).toMatch(/required/);
    expect(nameError('x'.repeat(61))).toMatch(/60/);
    expect(nameError(' Bat ')).toBeNull();
  });

  it('saves the generated sheet with the default frame counts', () => {
    expect(generatedAnimationsPatch()).toEqual({
      idle: { frames: 4, fps: 6 },
      hurt: { frames: 2, fps: 8 },
      death: { frames: 4, fps: 8 },
    });
  });
});
