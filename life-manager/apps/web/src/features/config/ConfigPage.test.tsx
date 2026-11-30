import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigPage } from './ConfigPage';

function fakePngFile(width: number, height: number, name = 'bat.png'): File {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new File([bytes], name, { type: 'image/png' });
}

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

interface Call {
  method: string;
  url: string;
  body: any;
}

function stubGameApi(initial: Array<Record<string, unknown>>, opts: { createError?: string } = {}) {
  let assets = [...initial];
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const json = (b: unknown, status = 200) => new Response(b === null ? null : JSON.stringify(b), { status });
    if (url.startsWith('/api/game/assets')) {
      calls.push({ method, url, body });
      const id = url.split('?')[0]!.split('/')[4];
      if (method === 'GET' && !id) return json(assets);
      if (method === 'POST') {
        if (opts.createError) return json({ error: 'bad_request', message: opts.createError }, 400);
        const created = asset({ id: 'new-1', name: body.name, energy: body.energy, tier: body.tier, enabled: body.enabled });
        assets = [...assets, created];
        return json(created, 201);
      }
      if (method === 'PATCH' && id) {
        assets = assets.map((a) => (a.id === id ? { ...a, ...body, animations: a.animations } : a));
        return json(assets.find((a) => a.id === id));
      }
      if (method === 'DELETE' && id) {
        const target = assets.find((a) => a.id === id);
        if (target?.built_in) return json({ error: 'conflict', message: 'built-in' }, 409);
        assets = assets.filter((a) => a.id !== id);
        return json(null, 204);
      }
    }
    if (url.includes('/api/auth/me')) return json({ username: 'operator', role: 'admin' });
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

const ROSTER = [
  asset({ id: 'b-slime', key: 'slime', name: 'Slime', built_in: true, placeholder: true }),
  asset({ id: 'b-brute', key: 'crowned_brute', name: 'Crowned Brute', built_in: true, placeholder: true, energy: 'any', tier: 'boss' }),
  asset({ id: 'u-bat', name: 'Bat', energy: 'shallow', tier: 'elite', enabled: false }),
];

describe('ConfigPage (/config): GAME and UPLINK tabs', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('switches between the GAME and UPLINK tabs', async () => {
    stubGameApi(ROSTER);
    renderPage();
    const gameTab = screen.getByRole('tab', { name: /GAME/ });
    const uplinkTab = screen.getByRole('tab', { name: /UPLINK/ });
    expect(gameTab.getAttribute('aria-selected')).toBe('true');
    expect(gameTab.style.borderRadius).toBe('0px');
    expect(gameTab.style.fontSize).toBe('12px');
    expect(screen.getByTestId('game-assets-panel')).toBeTruthy();

    fireEvent.click(uplinkTab);
    expect(uplinkTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('uplink-auth-panel')).toBeTruthy();
    expect(screen.getByTestId('mint-pat-btn')).toBeTruthy();
    expect(screen.getByTestId('generate-pairing-qr-btn')).toBeTruthy();
    // Same validation as the header modal.
    fireEvent.click(screen.getByTestId('mint-pat-btn'));
    expect(screen.getByTestId('pat-error-banner').textContent).toContain('PAT NAME REQUIRED');
    expect(screen.queryByTestId('game-assets-panel')).toBeNull();

    fireEvent.click(gameTab);
    expect(screen.getByTestId('game-assets-panel')).toBeTruthy();
  });

  it('lists every monster with badges, energy, tier and an animated idle preview', async () => {
    stubGameApi(ROSTER);
    renderPage();
    const slimeRow = await screen.findByTestId('game-asset-row-b-slime');
    expect(within(slimeRow).getByText('Slime')).toBeTruthy();
    expect(within(slimeRow).getByTestId('game-asset-builtin-b-slime')).toBeTruthy();
    expect(within(slimeRow).getByTestId('game-asset-placeholder-b-slime')).toBeTruthy();
    expect(within(slimeRow).getByTestId('game-asset-status-b-slime').textContent).toBe('ENABLED');
    const sprite = within(slimeRow).getByTestId('game-asset-sprite-b-slime');
    expect(sprite.getAttribute('data-animation')).toBe('idle');
    expect(sprite.getAttribute('data-sheet-url')).toBe('/api/game/assets/b-slime/sheet.png?v=1');
    expect(sprite.style.imageRendering).toBe('pixelated');

    const batRow = screen.getByTestId('game-asset-row-u-bat');
    expect(within(batRow).getByTestId('game-asset-status-u-bat').textContent).toBe('DISABLED');
    expect(within(batRow).getByText('SHALLOW')).toBeTruthy();
    expect(within(batRow).getByText('ELITE')).toBeTruthy();
    expect(within(batRow).queryByTestId('game-asset-builtin-u-bat')).toBeNull();
  });

  it('hides delete for built-ins and deletes user monsters after a confirmation', async () => {
    const calls = stubGameApi(ROSTER);
    renderPage();
    await screen.findByTestId('game-asset-row-b-slime');
    expect(screen.queryByTestId('game-asset-delete-b-slime')).toBeNull();
    expect(screen.queryByTestId('game-asset-delete-b-brute')).toBeNull();

    fireEvent.click(screen.getByTestId('game-asset-delete-u-bat'));
    fireEvent.click(screen.getByTestId('game-asset-delete-confirm-u-bat'));
    await waitFor(() => expect(screen.queryByTestId('game-asset-row-u-bat')).toBeNull());
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/game/assets/u-bat')).toBe(true);
  });

  it('enables and disables a monster', async () => {
    const calls = stubGameApi(ROSTER);
    renderPage();
    await screen.findByTestId('game-asset-row-b-slime');
    fireEvent.click(screen.getByTestId('game-asset-toggle-b-slime'));
    await waitFor(() => expect(screen.getByTestId('game-asset-status-b-slime').textContent).toBe('DISABLED'));
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({
      url: '/api/game/assets/b-slime',
      body: { enabled: false },
    });
    fireEvent.click(screen.getByTestId('game-asset-toggle-u-bat'));
    await waitFor(() => expect(screen.getByTestId('game-asset-status-u-bat').textContent).toBe('ENABLED'));
  });

  it('adds a monster: validates the form and the PNG client-side, previews the rows, sends base64', async () => {
    const user = userEvent.setup();
    const calls = stubGameApi(ROSTER);
    renderPage();
    await screen.findByTestId('game-asset-row-b-slime');
    fireEvent.click(screen.getByTestId('game-asset-add-btn'));
    const form = screen.getByTestId('game-asset-form');

    // Nothing filled: name and sheet errors, no request.
    fireEvent.click(within(form).getByTestId('game-asset-submit'));
    expect(within(form).getByText('Name is required.')).toBeTruthy();
    expect(within(form).getByTestId('game-asset-error-sheet').textContent).toMatch(/Choose a PNG/);

    // Wrong height.
    await user.upload(within(form).getByTestId('game-asset-file-input'), fakePngFile(128, 64));
    await waitFor(() =>
      expect(within(form).getByTestId('game-asset-error-sheet').textContent).toMatch(/96 px tall/),
    );
    // Not a multiple of 32.
    await user.upload(within(form).getByTestId('game-asset-file-input'), fakePngFile(100, 96));
    await waitFor(() =>
      expect(within(form).getByTestId('game-asset-error-sheet').textContent).toMatch(/multiple of 32/),
    );

    // A good 3-frame sheet: preview, frames clamped to 3.
    await user.upload(within(form).getByTestId('game-asset-file-input'), fakePngFile(96, 96));
    const preview = await within(form).findByTestId('game-asset-sheet-preview');
    expect(preview.getAttribute('width')).toBe('192');
    expect(preview.getAttribute('height')).toBe('192');
    expect(preview.style.imageRendering).toBe('pixelated');
    expect(within(form).getByTestId('game-asset-anim-preview-hurt')).toBeTruthy();
    expect((within(form).getByTestId('game-asset-frames-idle') as HTMLInputElement).value).toBe('3');
    expect(within(form).queryByTestId('game-asset-error-sheet')).toBeNull();

    // Too many frames for the sheet.
    fireEvent.change(within(form).getByTestId('game-asset-frames-idle'), { target: { value: '5' } });
    fireEvent.change(within(form).getByTestId('game-asset-name-input'), { target: { value: 'Bat King' } });
    fireEvent.click(within(form).getByTestId('game-asset-submit'));
    expect(within(form).getByTestId('game-asset-error-idle').textContent).toMatch(/only 3 frames wide/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    fireEvent.change(within(form).getByTestId('game-asset-frames-idle'), { target: { value: '3' } });
    fireEvent.change(within(form).getByTestId('game-asset-fps-idle'), { target: { value: '10' } });
    fireEvent.change(within(form).getByTestId('game-asset-energy-select'), { target: { value: 'deep' } });
    fireEvent.change(within(form).getByTestId('game-asset-tier-select'), { target: { value: 'elite' } });
    fireEvent.click(within(form).getByTestId('game-asset-submit'));

    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({
      kind: 'monster',
      name: 'Bat King',
      energy: 'deep',
      tier: 'elite',
      enabled: true,
      animations: { idle: { frames: 3, fps: 10 }, hurt: { frames: 2, fps: 8 }, death: { frames: 3, fps: 8 } },
    });
    expect(typeof post.body.sheet_png_base64).toBe('string');
    expect(atob(post.body.sheet_png_base64).charCodeAt(1)).toBe(0x50); // "P" of the PNG signature
    await waitFor(() => expect(screen.queryByTestId('game-asset-form')).toBeNull());
    expect(await screen.findByTestId('game-asset-row-new-1')).toBeTruthy();
  });

  it("shows the API's 400 message", async () => {
    const user = userEvent.setup();
    stubGameApi(ROSTER, { createError: 'the PNG has no image data (IDAT)' });
    renderPage();
    await screen.findByTestId('game-asset-row-b-slime');
    fireEvent.click(screen.getByTestId('game-asset-add-btn'));
    const form = screen.getByTestId('game-asset-form');
    fireEvent.change(within(form).getByTestId('game-asset-name-input'), { target: { value: 'Ghost' } });
    await user.upload(within(form).getByTestId('game-asset-file-input'), fakePngFile(128, 96));
    await within(form).findByTestId('game-asset-sheet-preview');
    fireEvent.click(within(form).getByTestId('game-asset-submit'));
    expect((await within(form).findByTestId('game-asset-api-error')).textContent).toContain(
      'the PNG has no image data (IDAT)',
    );
    expect(screen.getByTestId('game-asset-form')).toBeTruthy();
  });

  it('edits a user monster (fields + replaced PNG) and keeps built-in identity fixed', async () => {
    const user = userEvent.setup();
    const calls = stubGameApi(ROSTER);
    renderPage();
    await screen.findByTestId('game-asset-row-u-bat');

    fireEvent.click(screen.getByTestId('game-asset-edit-u-bat'));
    let form = screen.getByTestId('game-asset-form');
    expect((within(form).getByTestId('game-asset-name-input') as HTMLInputElement).value).toBe('Bat');
    fireEvent.change(within(form).getByTestId('game-asset-name-input'), { target: { value: 'Vampire Bat' } });
    fireEvent.change(within(form).getByTestId('game-asset-fps-hurt'), { target: { value: '12' } });
    await user.upload(within(form).getByTestId('game-asset-file-input'), fakePngFile(192, 96));
    await within(form).findByText(/192×96 px, 6 frames per row/);
    fireEvent.click(within(form).getByTestId('game-asset-submit'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.url).toBe('/api/game/assets/u-bat');
    expect(patch.body).toMatchObject({ name: 'Vampire Bat', energy: 'shallow', tier: 'elite', enabled: false });
    expect(patch.body.animations.hurt).toEqual({ frames: 2, fps: 12 });
    expect(typeof patch.body.sheet_png_base64).toBe('string');
    await waitFor(() => expect(screen.queryByTestId('game-asset-form')).toBeNull());

    // Built-in: name / energy / tier locked; only art, animations and enabled are sent.
    fireEvent.click(screen.getByTestId('game-asset-edit-b-slime'));
    form = screen.getByTestId('game-asset-form');
    expect((within(form).getByTestId('game-asset-name-input') as HTMLInputElement).disabled).toBe(true);
    expect((within(form).getByTestId('game-asset-energy-select') as HTMLSelectElement).disabled).toBe(true);
    expect((within(form).getByTestId('game-asset-tier-select') as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(within(form).getByTestId('game-asset-submit'));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2));
    const builtInPatch = calls.filter((c) => c.method === 'PATCH')[1]!;
    expect(builtInPatch.url).toBe('/api/game/assets/b-slime');
    expect(builtInPatch.body).not.toHaveProperty('name');
    expect(builtInPatch.body).not.toHaveProperty('energy');
    expect(builtInPatch.body).toHaveProperty('enabled', true);
  });

  it('explains when the game asset API is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ error: 'internal', message: 'proxy error' }), { status: 502 }),
    );
    renderPage();
    expect((await screen.findByTestId('game-assets-offline')).textContent).toContain('bundled monsters');
  });
});
