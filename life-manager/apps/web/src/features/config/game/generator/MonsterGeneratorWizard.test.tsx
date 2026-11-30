import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigPage } from '../../ConfigPage';
import { readPngSize } from '../sheetFile';
import type { RgbaImage } from './pixelate';
import { sheetCell } from './testImages';

// jsdom has no 2D canvas: the DOM image adapters are replaced; the codixel pipeline is real and
// runs on code-drawn creatures (one shape per fake "AI" image).
const canvasState = vi.hoisted(() => ({ encoded: [] as Array<{ width: number; height: number; data: Uint8ClampedArray }>, blobs: 0 }));

vi.mock('./canvas', async () => {
  const { creatureImage } = await import('./testImages');
  const shapes: Array<[string, () => RgbaImage]> = [
    ['POSE:idle_alt', () => creatureImage({ bodyW: 44, bodyH: 54 })],
    ['POSE:hurt', () => creatureImage({ bodyW: 40, bodyH: 58, offsetX: 6, body: [200, 60, 60] })],
    ['POSE:death_fall', () => creatureImage({ bodyW: 56, bodyH: 36 })],
    ['POSE:death_down', () => creatureImage({ bodyW: 70, bodyH: 20 })],
    ['REF', () => creatureImage({ bodyW: 40, bodyH: 60 })],
  ];
  const keyOf = (dataUrl: string) => {
    try {
      return atob(dataUrl.split(',')[1] ?? '');
    } catch {
      return '';
    }
  };
  const fakePng = (width: number, height: number) => {
    const bytes = new Uint8Array(64);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return bytes;
  };
  return {
    WORK_MAX_SIDE: 512,
    UPLOAD_MAX_SIDE: 768,
    decodeImage: vi.fn(async (dataUrl: string) => {
      const key = keyOf(dataUrl);
      const shape = shapes.find(([k]) => key.includes(k)) ?? shapes[shapes.length - 1]!;
      return shape[1]();
    }),
    toPngBase64: vi.fn(async (dataUrl: string) => (keyOf(dataUrl).includes('UPLOAD') ? 'UPLOAD_PNG' : 'APPROVED_PNG')),
    encodePng: vi.fn(async (img: RgbaImage) => {
      canvasState.encoded.push(img);
      return fakePng(img.width, img.height);
    }),
    rgbaToDataUrl: vi.fn((img: RgbaImage) => `data:image/png;base64,${img.width}x${img.height}`),
    pngBlobUrl: vi.fn(() => {
      canvasState.blobs += 1;
      return `blob:generated-sheet-${canvasState.blobs}`;
    }),
    revokeBlobUrl: vi.fn(),
  };
});

const animations = {
  idle: { row: 0, frames: 4, fps: 6, loop: true },
  hurt: { row: 1, frames: 2, fps: 8, loop: false },
  death: { row: 2, frames: 4, fps: 8, loop: false },
};

function asset(overrides: Record<string, unknown>) {
  return {
    kind: 'monster',
    key: null,
    built_in: false,
    placeholder: false,
    enabled: true,
    energy: 'quick',
    tier: 'normal',
    frame_width: 32,
    frame_height: 32,
    animations,
    sheet_width: 128,
    sheet_height: 96,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides,
    sheet_url: `/api/game/assets/${String(overrides.id)}/sheet.png?v=1`,
  };
}

interface Reply {
  status: number;
  body: unknown;
}

let remaining = 60;
function okReply(body: { step: string; pose?: string }): Reply {
  remaining -= 1;
  return {
    status: 200,
    body: {
      png_base64: btoa(body.step === 'reference' ? 'REF' : `POSE:${body.pose}`),
      mime: 'image/png',
      model: 'gemini-2.5-flash-image',
      step: body.step,
      pose: body.pose ?? null,
      remaining_today: remaining,
    },
  };
}

function stubApi(generate: (body: any, n: number) => Reply = okReply) {
  let assets = [asset({ id: 'b-slime', key: 'slime', name: 'Slime', built_in: true, placeholder: true })];
  const log: string[] = [];
  const calls = { generate: [] as any[], created: [] as any[], log };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === '/api/game/generate') {
      calls.generate.push(body);
      log.push(`generate:${body.step}:${body.pose ?? ''}`);
      const reply = generate(body, calls.generate.length);
      return json(reply.body, reply.status);
    }
    if (url.startsWith('/api/game/assets')) {
      log.push(`${method} assets`);
      if (method === 'GET') return json(assets);
      if (method === 'POST') {
        calls.created.push(body);
        const created = asset({ id: 'gen-1', name: body.name, energy: body.energy, tier: body.tier });
        assets = [...assets, created];
        return json(created, 201);
      }
    }
    return json([]);
  });
  return calls;
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConfigPage />
    </QueryClientProvider>,
  );
}

async function openWizard() {
  renderPage();
  fireEvent.click(await screen.findByTestId('game-asset-generate-btn'));
  return screen.findByTestId('monster-generator', {}, { timeout: 5000 });
}

async function generateReference(prompt = 'a grumpy moss golem with amber eyes') {
  fireEvent.change(screen.getByTestId('generator-prompt'), { target: { value: prompt } });
  fireEvent.click(screen.getByTestId('generator-generate'));
  return screen.findByTestId('generator-reference-image');
}

async function approveReferenceAndBase() {
  fireEvent.click(screen.getByTestId('generator-use-reference'));
  await screen.findByTestId('generator-base-4x');
  fireEvent.click(screen.getByTestId('generator-approve-base'));
  await screen.findByTestId('generator-step-poses');
}

function pngFile(marker: string, name = 'my-bat.png', type = 'image/png'): File {
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const bytes = new Uint8Array([...head, ...Array.from(marker, (c) => c.charCodeAt(0))]);
  return new File([bytes], name, { type });
}

const poseCalls = (calls: { generate: any[] }) => calls.generate.filter((b) => b.step === 'pose').map((b) => b.pose);

describe('MonsterGeneratorWizard (Config > GAME > GENERATE WITH AI)', () => {
  beforeEach(() => {
    remaining = 60;
    canvasState.encoded.length = 0;
    canvasState.blobs = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('walks reference → pixelate → poses → save and posts a 128x96 sheet', async () => {
    const calls = stubApi();
    const wizard = await openWizard();
    expect(wizard.style.borderRadius).toBe('0px');
    expect(screen.getByTestId('generator-step-1').getAttribute('aria-current')).toBe('step');
    expect(screen.getByTestId('generator-generate')).toHaveProperty('disabled', true);

    // 1 REFERENCE
    const ref = await generateReference();
    expect(ref.getAttribute('data-origin')).toBe('ai');
    expect(calls.generate[0]).toEqual({ step: 'reference', prompt: 'a grumpy moss golem with amber eyes' });
    expect(screen.getByTestId('generator-remaining').textContent).toBe('59 GENERATIONS LEFT TODAY');
    expect(screen.getByTestId('generator-generate').textContent).toContain('REGENERATE');
    fireEvent.click(screen.getByTestId('generator-generate'));
    await waitFor(() => expect(screen.getByTestId('generator-remaining').textContent).toBe('58 GENERATIONS LEFT TODAY'));
    expect(calls.generate).toHaveLength(2);

    // 2 PIXELATE
    fireEvent.click(screen.getByTestId('generator-use-reference'));
    const big = await screen.findByTestId('generator-base-4x');
    const small = screen.getByTestId('generator-base-1x');
    expect(screen.getByTestId('generator-step-2').getAttribute('aria-current')).toBe('step');
    expect(small.getAttribute('width')).toBe('32');
    expect(big.getAttribute('width')).toBe('128');
    expect(big.style.imageRendering).toBe('pixelated');
    expect(screen.getByTestId('generator-pixelate-reference')).toBeTruthy();
    expect((screen.getByTestId('generator-colors') as HTMLInputElement).value).toBe('12');
    expect((screen.getByTestId('generator-tolerance') as HTMLInputElement).value).toBe('48');
    expect((screen.getByTestId('generator-erode') as HTMLInputElement).value).toBe('0');
    expect((screen.getByTestId('generator-outline') as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByTestId('generator-colors'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('generator-outline'));
    await waitFor(() => expect(screen.getByTestId('generator-palette-size').textContent).toMatch(/^[1-4] COLORS \+ OUTLINE$/));
    fireEvent.click(screen.getByTestId('generator-approve-base'));

    // 3 POSES
    await screen.findByTestId('generator-step-poses');
    expect(screen.getByTestId('generator-pose-cost').textContent).toBe('This makes 4 image generations.');
    fireEvent.click(screen.getByTestId('generator-generate-poses'));
    expect(await screen.findByTestId('generator-pose-progress')).toBeTruthy();
    await screen.findByTestId('generator-animation-preview', {}, { timeout: 4000 });
    expect(poseCalls(calls)).toEqual(['idle_alt', 'hurt', 'death_fall', 'death_down']);
    for (const body of calls.generate.filter((b) => b.step === 'pose')) {
      expect(body.base_png_base64).toBe('APPROVED_PNG');
    }
    for (const pose of ['idle_alt', 'hurt', 'death_fall', 'death_down']) {
      expect(screen.getByTestId(`generator-pose-${pose}`).getAttribute('data-status')).toBe('done');
      expect(screen.getByTestId(`generator-pose-frame-${pose}`).getAttribute('width')).toBe('128');
    }
    for (let n = 1; n <= 10; n += 1) expect(screen.getByTestId(`generator-frame-${n}`)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('generator-anim-idle')).toBeTruthy());
    expect(screen.getByTestId('generator-anim-hurt')).toBeTruthy();
    expect(screen.getByTestId('generator-anim-death')).toBeTruthy();
    expect(screen.getByTestId('generator-pose-cost').textContent).toMatch(/All 4 poses are generated/);
    expect(screen.getByTestId('generator-remaining').textContent).toBe('54 GENERATIONS LEFT TODAY');
    fireEvent.click(screen.getByTestId('generator-approve-animation'));

    // 4 SAVE
    const form = await screen.findByTestId('generator-step-save');
    const name = within(form).getByTestId('generator-name') as HTMLInputElement;
    expect(name.value).toBe('Grumpy Moss Golem');
    expect((within(form).getByTestId('generator-energy') as HTMLSelectElement).value).toBe('quick');
    expect((within(form).getByTestId('generator-tier') as HTMLSelectElement).value).toBe('normal');
    fireEvent.change(name, { target: { value: 'Moss Golem' } });
    fireEvent.change(within(form).getByTestId('generator-energy'), { target: { value: 'deep' } });
    fireEvent.change(within(form).getByTestId('generator-tier'), { target: { value: 'elite' } });
    await waitFor(() => expect(within(form).getByTestId('generator-sheet-preview').getAttribute('src')).toMatch(/^blob:/));
    const encodedBefore = canvasState.encoded.length;
    fireEvent.click(within(form).getByTestId('generator-save'));

    await waitFor(() => expect(calls.created).toHaveLength(1));
    const payload = calls.created[0];
    expect(payload).toMatchObject({
      kind: 'monster',
      name: 'Moss Golem',
      energy: 'deep',
      tier: 'elite',
      enabled: true,
      animations: { idle: { frames: 4, fps: 6 }, hurt: { frames: 2, fps: 8 }, death: { frames: 4, fps: 8 } },
    });
    expect(typeof payload.sheet_png_base64).toBe('string');
    const bytes = Uint8Array.from(atob(payload.sheet_png_base64), (c) => c.charCodeAt(0));
    expect(readPngSize(bytes)).toEqual({ width: 128, height: 96 });

    // The sheet the PNG was encoded from: rows idle / hurt (cols 0-1) / death.
    const sheet = canvasState.encoded[encodedBefore]!;
    expect([sheet.width, sheet.height]).toEqual([128, 96]);
    const opaque = (col: number, row: number) => sheetCell(sheet, col, row).filter((px) => px[3] > 0);
    for (let col = 0; col < 4; col += 1) expect(opaque(col, 0).length).toBeGreaterThan(0);
    expect(opaque(0, 1).length).toBeGreaterThan(0);
    expect(opaque(1, 1).length).toBeGreaterThan(0);
    expect(opaque(1, 1).every(([r, g, b]) => r === 246 && g === 246 && b === 244)).toBe(true);
    expect(opaque(2, 1)).toHaveLength(0);
    expect(opaque(3, 1)).toHaveLength(0);
    expect(opaque(2, 2).every((px) => px[3] === 128)).toBe(true);
    expect(opaque(3, 2).every((px) => px[3] === 38)).toBe(true);
    // Every frame stands on the bottom row of its cell.
    for (const [col, row] of [[0, 0], [1, 0], [0, 1], [0, 2], [1, 2]] as const) {
      expect(sheetCell(sheet, col, row).slice(31 * 32).some((px) => px[3] > 0)).toBe(true);
    }

    // Closes and refreshes the roster.
    await waitFor(() => expect(screen.queryByTestId('monster-generator')).toBeNull());
    expect(await screen.findByTestId('game-asset-row-gen-1')).toBeTruthy();
    expect(calls.log.lastIndexOf('GET assets')).toBeGreaterThan(calls.log.indexOf('POST assets'));
  });

  it('explains 503 not configured, 429 daily limit and 502 upstream errors', async () => {
    const replies: Reply[] = [
      { status: 503, body: { error: 'not_configured' } },
      { status: 429, body: { error: 'rate_limited', message: '60 generations per day' } },
      { status: 502, body: { error: 'upstream', message: 'the model refused the prompt' } },
    ];
    stubApi((body, n) => replies[n - 1] ?? okReply(body));
    await openWizard();
    fireEvent.change(screen.getByTestId('generator-prompt'), { target: { value: 'slime king' } });

    fireEvent.click(screen.getByTestId('generator-generate'));
    expect((await screen.findByTestId('generator-error')).textContent).toBe(
      'Nano Banana is not configured: set NANOBANANA_API in .env',
    );
    fireEvent.click(screen.getByTestId('generator-generate'));
    await waitFor(() =>
      expect(screen.getByTestId('generator-error').textContent).toMatch(/Daily generation limit reached: 60 generations per day/),
    );
    fireEvent.click(screen.getByTestId('generator-generate'));
    await waitFor(() =>
      expect(screen.getByTestId('generator-error').textContent).toBe('The image model failed: the model refused the prompt'),
    );
    expect(screen.queryByTestId('generator-reference-image')).toBeNull();

    // A later success clears the error.
    fireEvent.click(screen.getByTestId('generator-generate'));
    await screen.findByTestId('generator-reference-image');
    expect(screen.queryByTestId('generator-error')).toBeNull();
  });

  it('uses an uploaded image as it is without a description, and sends it along with one', async () => {
    const calls = stubApi();
    await openWizard();

    // Not a PNG / JPEG (whatever the picker allowed): refused.
    const user = userEvent.setup({ applyAccept: false });
    await user.upload(
      screen.getByTestId('generator-upload'),
      new File([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39])], 'x.gif', { type: 'image/gif' }),
    );
    expect((await screen.findByTestId('generator-error')).textContent).toBe('Upload a PNG or JPEG image.');

    await user.upload(screen.getByTestId('generator-upload'), pngFile('UPLOAD'));
    const img = await screen.findByTestId('generator-reference-image');
    expect(img.getAttribute('data-origin')).toBe('upload');
    expect(screen.getByTestId('generator-reference-label').textContent).toContain('my-bat.png');
    expect(screen.getByTestId('generator-generate')).toHaveProperty('disabled', true);

    fireEvent.click(screen.getByTestId('generator-use-reference'));
    await screen.findByTestId('generator-base-4x');
    expect(calls.generate).toHaveLength(0);

    // Back, with a description: the upload goes to the generator as the reference image.
    fireEvent.click(screen.getByTestId('generator-back'));
    await generateReference('make it a fire bat');
    expect(calls.generate[0]).toEqual({
      step: 'reference',
      prompt: 'make it a fire bat',
      reference_png_base64: 'UPLOAD_PNG',
    });
    expect(screen.getByTestId('generator-reference-image').getAttribute('data-origin')).toBe('ai');
  });

  it('stops the poses on a 429, then generates the missing ones and regenerates a single pose', async () => {
    let failHurt = true;
    const calls = stubApi((body) => {
      if (body.step === 'pose' && body.pose === 'hurt' && failHurt) {
        failHurt = false;
        return { status: 429, body: { error: 'rate_limited', message: 'try tomorrow' } };
      }
      return okReply(body);
    });
    await openWizard();
    await generateReference();
    await approveReferenceAndBase();

    fireEvent.click(screen.getByTestId('generator-generate-poses'));
    expect((await screen.findByTestId('generator-poses-error')).textContent).toMatch(/Daily generation limit reached/);
    await waitFor(() => expect(screen.queryByTestId('generator-pose-progress')).toBeNull());
    expect(poseCalls(calls)).toEqual(['idle_alt', 'hurt']);
    expect(screen.getByTestId('generator-pose-idle_alt').getAttribute('data-status')).toBe('done');
    expect(screen.getByTestId('generator-pose-hurt').getAttribute('data-status')).toBe('error');
    expect(screen.getByTestId('generator-pose-death_fall').getAttribute('data-status')).toBe('idle');
    expect(screen.getByTestId('generator-approve-animation')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('generator-pose-cost').textContent).toBe(
      'This makes 3 image generations (missing poses only).',
    );
    expect(screen.getByTestId('generator-generate-poses').textContent).toContain('MISSING');

    fireEvent.click(screen.getByTestId('generator-generate-poses'));
    await screen.findByTestId('generator-animation-preview', {}, { timeout: 4000 });
    expect(poseCalls(calls)).toEqual(['idle_alt', 'hurt', 'hurt', 'death_fall', 'death_down']);
    expect(screen.queryByTestId('generator-poses-error')).toBeNull();

    fireEvent.click(screen.getByTestId('generator-pose-regenerate-death_down'));
    await waitFor(() => expect(poseCalls(calls)).toHaveLength(6));
    expect(poseCalls(calls)[5]).toBe('death_down');
    await waitFor(() => expect(screen.getByTestId('generator-pose-death_down').getAttribute('data-status')).toBe('done'));
    await waitFor(() => expect(screen.queryByTestId('generator-pose-progress')).toBeNull());
    expect(screen.getByTestId('generator-approve-animation')).toHaveProperty('disabled', false);
  });

  it('closes without saving', async () => {
    const calls = stubApi();
    await openWizard();
    fireEvent.click(screen.getByTestId('generator-close'));
    await waitFor(() => expect(screen.queryByTestId('monster-generator')).toBeNull());
    expect(calls.created).toHaveLength(0);
    expect(screen.getByTestId('game-asset-generate-btn')).toHaveProperty('disabled', false);
  });
});
