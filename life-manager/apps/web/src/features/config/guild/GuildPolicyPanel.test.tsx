import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigPage } from '../ConfigPage';

interface Call {
  method: string;
  url: string;
  body: any;
}

function stubPolicyApi(initial: Record<string, string>, opts: { putError?: string } = {}) {
  const calls: Call[] = [];
  let policy = { ...initial };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url === '/api/guild/policy') {
      if (method === 'PUT') {
        if (opts.putError) return json({ error: 'bad_request', message: opts.putError }, 400);
        policy = { ...policy, ...body };
      }
      return json(policy);
    }
    return json([]);
  });
  return calls;
}

function renderConfig() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConfigPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Config › GUILD (guild policy)', () => {
  it('opens from its tab, shows every domain (APPROVE by default) and saves a change with PUT', async () => {
    const calls = stubPolicyApi({ dashboards: 'READ', todos: 'AUTO' });
    renderConfig();
    const tab = screen.getByRole('tab', { name: /GUILD/ });
    fireEvent.click(tab);
    expect(tab.getAttribute('aria-selected')).toBe('true');
    const panel = await screen.findByTestId('guild-policy-panel');
    await waitFor(() => expect(within(panel).getByTestId('guild-policy-todos-auto').getAttribute('aria-pressed')).toBe('true'));
    expect(within(panel).getByTestId('guild-policy-dashboards-read').getAttribute('aria-pressed')).toBe('true');
    // Domains the backend didn't return default to APPROVE.
    expect(within(panel).getByTestId('guild-policy-finance-approve').getAttribute('aria-pressed')).toBe('true');
    for (const d of ['dashboards', 'todos', 'routines', 'goals', 'courses', 'finance', 'servers']) {
      expect(within(panel).getByTestId(`guild-policy-row-${d}`)).toBeTruthy();
    }
    const save = within(panel).getByTestId('guild-policy-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(panel).getByTestId('guild-policy-goals-auto'));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeTruthy());
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      dashboards: 'READ',
      todos: 'AUTO',
      routines: 'APPROVE',
      goals: 'AUTO',
      courses: 'APPROVE',
      finance: 'APPROVE',
      servers: 'APPROVE',
    });
    expect((await within(panel).findByTestId('guild-policy-status')).textContent).toContain('saved');
  });

  it('links the visitor looks to the GALLERY tab filtered to visitors', async () => {
    const calls = stubPolicyApi({});
    renderConfig();
    fireEvent.click(screen.getByRole('tab', { name: /GUILD/ }));
    const looks = await screen.findByTestId('guild-visitor-looks');
    expect(looks.textContent).toContain('approved visitor characters');
    fireEvent.click(within(looks).getByTestId('guild-visitor-looks-gallery-link'));
    expect(screen.getByRole('tab', { name: /GALLERY/ }).getAttribute('aria-selected')).toBe('true');
    expect((await screen.findByTestId('char-gallery-filter-kind-visitor')).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/gallery?kind=visitor')).toBe(true));
  });

  it('reports a refused save and can reset the draft', async () => {
    stubPolicyApi({}, { putError: 'unknown domain' });
    renderConfig();
    fireEvent.click(screen.getByRole('tab', { name: /GUILD/ }));
    const panel = await screen.findByTestId('guild-policy-panel');
    fireEvent.click(await within(panel).findByTestId('guild-policy-servers-read'));
    fireEvent.click(within(panel).getByTestId('guild-policy-save'));
    expect((await within(panel).findByTestId('guild-policy-status')).textContent).toContain('unknown domain');
    fireEvent.click(within(panel).getByTestId('guild-policy-reset'));
    expect(within(panel).getByTestId('guild-policy-servers-approve').getAttribute('aria-pressed')).toBe('true');
  });
});
