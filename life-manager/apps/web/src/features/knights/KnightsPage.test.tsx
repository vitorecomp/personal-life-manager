import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivacyMaskProvider } from '@hermes/ui';
import { KnightsPage } from './KnightsPage';
import type { GuildKnight, GuildState } from './guildTypes';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const knight = (over: Partial<GuildKnight>): GuildKnight => ({
  id: 'k0',
  slug: 'k0',
  name: 'K0',
  archetype: 'paladin',
  gender: 'male',
  is_champion: false,
  crest_color: '#d94a4a',
  enabled: true,
  is_paused: false,
  state: 'idle',
  budget_left_pct: 80,
  tokens_left_pct: 70,
  pending_approvals: 0,
  queued_quests: 0,
  ...over,
});

const quest = (id: string, agent: GuildKnight, title: string) => ({
  id,
  agent_id: agent.id,
  agent_slug: agent.slug,
  agent_name: agent.name,
  title,
  input: title,
  position: 0,
  status: 'queued' as const,
  source: 'manual' as const,
  attempts: 0,
  created_at: '2026-11-30T10:00:00Z',
  updated_at: '2026-11-30T10:00:00Z',
});

const CHRONOS = knight({
  id: 'k1',
  slug: 'sir-chronos',
  name: 'Sir Chronos',
  is_champion: true,
  hermes_profile: 'knight-sir-chronos',
  state: 'working',
  current_run: { id: 'r1', status: 'running', started_at: '2026-11-30T10:00:00Z', gateway_session_id: 'sess_k1' },
  current_quest_title: 'Morning pulse',
  elapsed_s: 95,
  budget_left_pct: 72,
  tokens_left_pct: 64,
});
const LYRA = knight({
  id: 'k2',
  slug: 'lyra',
  name: 'Lyra',
  archetype: 'lore_warden',
  gender: 'female',
  crest_color: '#8a4fc9',
  state: 'waiting',
  pending_approvals: 1,
  current_run: {
    id: 'r2',
    status: 'waiting_for_approval',
    started_at: '2026-11-30T10:00:00Z',
    pending_approval: { kind: 'approval', event: { command: 'rm -rf build', description: 'Dangerous command', choices: ['once', 'session', 'always', 'deny'] } },
  },
});
const BRANN = knight({ id: 'k3', slug: 'brann', name: 'Brann', archetype: 'vanguard' });
const MIRA = knight({
  id: 'k4',
  slug: 'mira',
  name: 'Mira',
  archetype: 'inquisitor',
  gender: 'female',
  state: 'waiting',
  current_run: { id: 'r4', status: 'waiting_for_approval', started_at: '2026-11-30T10:00:00Z', pending_approval: { kind: 'clarify', event: { question: 'Which week?' } } },
});

function makeState(over: Partial<GuildState> = {}): GuildState {
  return {
    knights: [CHRONOS, LYRA, BRANN, MIRA],
    queue: [quest('q1', BRANN, 'Scan alerts'), quest('q2', CHRONOS, 'Weekly review'), quest('q3', BRANN, 'Prune notes')],
    visitors: [{ session_id: 'sess_v1', source: 'telegram', title: 'Trip to Lisbon', look: 'traveler', gender: 'male', seed: 1 }],
    capacity: { active: 1, max: 4 },
    policy: { todos: 'APPROVE', finance: 'APPROVE' },
    gateway_online: true,
    generated_at: '2026-11-30T10:00:00Z',
    ...over,
  };
}

const agentRow = (k: GuildKnight) => ({
  id: k.id,
  slug: k.slug,
  name: k.name,
  knight_archetype: k.archetype,
  gender: k.gender,
  is_champion: k.is_champion,
  hermes_profile: k.hermes_profile ?? null,
  briefing: k.is_champion ? 'Own the pulse.' : null,
  crest_color: k.crest_color,
  grid_pos: { x: 0, y: 0 },
  system_prompt: 'Do the work.',
  model_config: { thinking_effort: 'medium' },
  tools_policy: { 'todos.*': 'AUTO' },
  monthly_budget_cents: 500,
  is_mastermind_member: false,
  enabled: true,
  version: 1,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
});

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

interface Call {
  method: string;
  url: string;
  body: any;
}

type Listener = (e: MessageEvent) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  closed = false;
  listeners: Record<string, Listener[]> = {};
  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== fn);
  }
  close() {
    this.closed = true;
  }
  emit(data: unknown, type = 'message') {
    const event = new MessageEvent(type, { data: JSON.stringify(data) });
    for (const fn of this.listeners[type] ?? []) fn(event);
  }
}

function sseResponse(frames: Array<[string, unknown]>): Response {
  const text = frames.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const galleryLook = (id: string, archetype: string, gender: string, usedBy: Array<{ id: string; name: string }> = []) => ({
  id,
  kind: 'knight',
  name: `Look ${id}`,
  status: 'approved',
  built_in: false,
  placeholder: false,
  meta: { archetype, gender },
  tags: [],
  used_by: usedBy,
  sheet_url: `/api/game/assets/${id}/sheet.png`,
  portrait_url: `/api/gallery/${id}/portrait.png`,
});

const GALLERY_LOOKS = [
  galleryLook('look-v1', 'vanguard', 'male', [{ id: 'k1', name: 'Sir Chronos' }]),
  galleryLook('look-v2', 'vanguard', 'male'),
  galleryLook('look-p1', 'paladin', 'male'),
  galleryLook('look-vf', 'vanguard', 'female'),
];

function stubApi(initial: GuildState = makeState()) {
  const calls: Call[] = [];
  let state = initial;
  let councilTurns: unknown[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(b === null ? null : JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
    const path = url.split('?')[0]!;
    if (path === '/api/guild/state') return json(state);
    if (path === '/api/mcp/approvals') {
      return json([{ id: 'a1', session_key: 'guild', tool_name: 'todos_create_task', payload_json: { title: 'Dentist' }, status: 'pending', agent_run_id: null, created_at: '' }]);
    }
    if (path === '/api/agent-runs') {
      return json([{ id: 'r0', agent_id: 'k1', status: 'completed', started_at: '2026-11-29T08:00:00Z', finished_at: '2026-11-29T08:01:00Z', output_text: 'Yesterday went fine.' }]);
    }
    if (/^\/api\/agent-runs\/[^/]+\/(steer|stop|approval|clarify)$/.test(path)) return json({ run: {}, gateway: {} });
    if (path === '/api/agents' && method === 'POST') return json({ ...agentRow(knight({ id: 'k-new', slug: body.slug, name: body.name })) }, 201);
    const agent = path.match(/^\/api\/agents\/([^/]+)$/);
    if (agent && method === 'GET') return json(agentRow(state.knights.find((k) => k.id === agent[1])!));
    if (agent && method === 'PUT') return json(agentRow(state.knights.find((k) => k.id === agent[1])!));
    if (/^\/api\/agents\/[^/]+\/(promote|demote)$/.test(path)) return json(agentRow(CHRONOS));
    if (/^\/api\/agents\/[^/]+\/triggers$/.test(path)) return json([]);
    if (/^\/api\/agents\/[^/]+\/quests$/.test(path)) return json({ quest: quest('q-new', CHRONOS, body.input), run: null }, 201);
    if (/^\/api\/quests\/[^/]+$/.test(path)) return json(quest(path.split('/')[3]!, BRANN, 'x'));
    if (path === '/api/hermes/gateway/sessions/sess_v1/messages') {
      return json({ object: 'list', data: [{ id: 1, role: 'user', content: 'Plan 3 days in Lisbon' }, { id: 2, role: 'assistant', content: 'Day 1: Alfama.' }] });
    }
    if (path === '/api/hermes/gateway/sessions/sess_v1/chat/stream') {
      return sseResponse([
        ['run.started', { run_id: 'run_chat' }],
        ['assistant.delta', { delta: 'Hello ' }],
        ['assistant.delta', { delta: 'from the gateway.' }],
        ['assistant.completed', { content: 'Hello from the gateway.' }],
        ['done', {}],
      ]);
    }
    if (path === '/api/hermes/gateway/sessions/sess_v1/recruit') {
      return body.mode === 'new_knight'
        ? json({ draft: { name: 'Lisbon Guide', archetype: 'vanguard', gender: 'female', system_prompt: 'Plan trips.' } })
        : json({ quest: quest('q-hand', BRANN, 'Continue the Lisbon session'), run: null }, 201);
    }
    if (path === '/api/hermes/gateway/sessions/sess_v1' && method === 'DELETE') return json(null, 204);
    if (path === '/api/guild/council' && method === 'POST') {
      return json({ id: 'c1', topic: body.topic, agent_ids: body.agent_ids, status: 'running', turns: [] }, 201);
    }
    if (path === '/api/guild/council/c1') return json({ id: 'c1', topic: 'Next quarter', agent_ids: ['k1', 'k3'], status: 'running', turns: councilTurns });
    if (path === '/api/guild/council/c1/round') return json({ id: 'c1', topic: 'Next quarter', agent_ids: ['k1', 'k3'], status: 'running', turns: councilTurns });
    if (path === '/api/guild/council/c1/conclude') {
      return json({ deliverables: [{ agent_id: 'k3', title: 'Finish the Rust course', input: 'Finish the Rust course by March' }] });
    }
    if (path === '/api/guild/council/c1/approve') return json({ quests: [] });
    if (path === '/api/gallery' && method === 'GET') return json(GALLERY_LOOKS);
    if (path === '/api/gallery/credits') return json({ balance: 2, log: [] });
    if (path === '/api/gallery/jobs' && method === 'POST') return json({ jobs: [{ id: 'jg1', status: 'queued', params: body }] }, 201);
    if (/^\/api\/agents\/[^/]+\/look$/.test(path)) return json({ ok: true });
    return json(method === 'GET' ? [] : {});
  });
  return {
    calls,
    setState: (next: GuildState) => {
      state = next;
    },
    setCouncilTurns: (turns: unknown[]) => {
      councilTurns = turns;
    },
    find: (method: string, path: string) => calls.filter((c) => c.method === method && c.url.split('?')[0] === path),
  };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PrivacyMaskProvider masked={false} storageKey="">
        <KnightsPage />
      </PrivacyMaskProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  MockEventSource.instances = [];
  vi.stubGlobal('EventSource', MockEventSource);
  // jsdom has no 2D canvas: the hall simply draws nothing.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function selectKnight(slug: string) {
  fireEvent.click(await screen.findByTestId(`guild-card-${slug}`));
  return screen.findByTestId('guild-knight-panel');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Guild page (/agents)', () => {
  it('shows a status card per knight with state, quest, approvals and budget / token bars; champions get the gold frame', async () => {
    stubApi();
    renderPage();
    const card = await screen.findByTestId('guild-card-sir-chronos');
    expect(card.className).toContain('guild-card--champion');
    expect(card.getAttribute('data-archetype')).toBe('paladin');
    expect(within(card).getByText('◆')).toBeTruthy();
    expect(within(card).getByText('WORKING')).toBeTruthy();
    expect(within(card).getByText('Morning pulse')).toBeTruthy();
    expect(within(card).getByTestId('guild-card-elapsed-sir-chronos').textContent).toMatch(/^1:3\d$/);
    expect(card.querySelector('[data-knight-part="budget-bar"] [role="meter"]')?.getAttribute('aria-valuenow')).toBe('72');
    expect(card.querySelector('[data-knight-part="tokens-bar"] [role="meter"]')?.getAttribute('aria-valuenow')).toBe('64');
    const lyra = screen.getByTestId('guild-card-lyra');
    expect(lyra.className).not.toContain('guild-card--champion');
    expect(within(lyra).getByTestId('guild-card-approvals-lyra').textContent).toContain('1');
    // The hall's accessible roster places each knight in its area.
    const roster = screen.getByTestId('guild-hall-roster');
    expect(roster.querySelector('[data-knight-id="k1"]')?.getAttribute('data-zone')).toBe('war_table');
    expect(roster.querySelector('[data-knight-id="k2"]')?.getAttribute('data-zone')).toBe('shrine');
    expect(roster.querySelector('[data-knight-id="k3"]')?.getAttribute('data-zone')).toBe('barracks');
    expect(roster.querySelector('[data-visitor-id="sess_v1"]')?.getAttribute('data-zone')).toBe('tavern');
    // Click = select.
    fireEvent.click(card);
    expect(card.getAttribute('aria-pressed')).toBe('true');
    expect(within(await screen.findByTestId('guild-knight-panel')).getByTestId('guild-panel-name').textContent).toContain('Sir Chronos');
  });

  it('steers, queues, stops and pauses through the right endpoints, and streams the run transcript', async () => {
    const api = stubApi();
    renderPage();
    const panel = await selectKnight('sir-chronos');
    await waitFor(() => expect(MockEventSource.instances.some((s) => s.url === '/api/agent-runs/r1/stream')).toBe(true));
    const stream = MockEventSource.instances.find((s) => s.url === '/api/agent-runs/r1/stream')!;
    act(() => {
      stream.emit({ event: 'message.delta', delta: 'Checking ', seq: 1 });
      stream.emit({ event: 'message.delta', delta: 'your todos.', seq: 2 });
      stream.emit({ event: 'tool.started', tool: 'mcp__plm__todos_list_tasks', preview: 'listing', tool_call_id: 'c1', seq: 3 });
    });
    const transcript = within(panel).getByTestId('guild-transcript');
    expect(transcript.textContent).toContain('Checking your todos.');
    expect(transcript.textContent).toContain('todos_list_tasks');
    expect(within(panel).getByTestId('guild-open-hermes').getAttribute('href')).toBe('/hermes?session=sess_k1');

    const input = within(panel).getByTestId('guild-message-input');
    fireEvent.change(input, { target: { value: 'Overdue first' } });
    fireEvent.click(within(panel).getByTestId('guild-steer-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agent-runs/r1/steer')[0]?.body).toEqual({ message: 'Overdue first' }));

    fireEvent.change(input, { target: { value: 'Draft the weekly review' } });
    fireEvent.click(within(panel).getByTestId('guild-queue-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agents/k1/quests')[0]?.body).toEqual({ input: 'Draft the weekly review' }));

    fireEvent.click(within(panel).getByTestId('guild-stop-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agent-runs/r1/stop')).toHaveLength(1));

    fireEvent.click(within(panel).getByTestId('toggle-pause-knight-btn'));
    await waitFor(() => expect(api.find('PUT', '/api/agents/k1')[0]?.body).toEqual({ enabled: false }));
  });

  it('answers the shrine: gateway approvals, clarify questions and app MCP approvals', async () => {
    const api = stubApi();
    renderPage();
    const lyra = await selectKnight('lyra');
    expect(within(lyra).getByTestId('guild-shrine-approval').textContent).toContain('rm -rf build');
    fireEvent.click(within(lyra).getByTestId('guild-approval-session'));
    await waitFor(() => expect(api.find('POST', '/api/agent-runs/r2/approval')[0]?.body).toEqual({ choice: 'session' }));

    const mira = await selectKnight('mira');
    expect(within(mira).getByTestId('guild-shrine-clarify').textContent).toContain('Which week?');
    fireEvent.change(within(mira).getByTestId('guild-clarify-input'), { target: { value: 'Next week' } });
    fireEvent.click(within(mira).getByTestId('guild-clarify-send'));
    await waitFor(() => expect(api.find('POST', '/api/agent-runs/r4/clarify')[0]?.body).toEqual({ answer: 'Next week' }));

    // Back to the ledger: the shrine lists the app MCP approval too.
    fireEvent.click(within(screen.getByTestId('guild-knight-panel')).getByTestId('guild-panel-close'));
    const overview = await screen.findByTestId('guild-overview-panel');
    fireEvent.click(await within(overview).findByTestId('guild-mcp-approve-a1'));
    await waitFor(() => expect(api.find('POST', '/api/mcp/approvals/a1/approve')).toHaveLength(1));
  });

  it('reorders the quest board (buttons and drag) and cancels quests', async () => {
    const api = stubApi();
    renderPage();
    const board = await screen.findByTestId('guild-quest-board');
    fireEvent.click(within(board).getByTestId('guild-quest-down-q1'));
    await waitFor(() => expect(api.find('PATCH', '/api/quests/q1')[0]?.body).toEqual({ before_quest_id: 'q3' }));

    const items = () => within(screen.getByTestId('guild-quest-board')).getAllByRole('listitem');
    // Drag "Prune notes" (q3) onto the first row.
    fireEvent.dragStart(screen.getByTestId('guild-quest-q3'));
    fireEvent.dragOver(items()[0]!);
    fireEvent.drop(items()[0]!);
    await waitFor(() => expect(api.find('PATCH', '/api/quests/q3')[0]?.body).toEqual({ before_quest_id: 'q2' }));
    expect(items()[0]!.textContent).toContain('Prune notes');

    fireEvent.click(screen.getByTestId('guild-quest-cancel-q2'));
    await waitFor(() => expect(api.find('PATCH', '/api/quests/q2')[0]?.body).toEqual({ status: 'cancelled' }));
  });

  it('chats with a visitor, ends the session, recruits it as a new knight or hands it to one', async () => {
    const api = stubApi();
    renderPage();
    fireEvent.click(await screen.findByTestId('guild-visitor-sess_v1'));
    const panel = await screen.findByTestId('guild-visitor-panel');
    expect(within(panel).getByTestId('guild-visitor-title').textContent).toBe('Trip to Lisbon');
    await waitFor(() => expect(within(panel).getByTestId('guild-visitor-transcript').textContent).toContain('Day 1: Alfama.'));

    fireEvent.change(within(panel).getByTestId('guild-visitor-input'), { target: { value: 'And day 4?' } });
    fireEvent.click(within(panel).getByTestId('guild-visitor-send'));
    await waitFor(() => expect(within(panel).getByTestId('guild-visitor-transcript').textContent).toContain('Hello from the gateway.'));
    expect(api.find('POST', '/api/hermes/gateway/sessions/sess_v1/chat/stream')[0]?.body).toEqual({ message: 'And day 4?' });

    fireEvent.change(within(panel).getByTestId('guild-hand-to-select'), { target: { value: 'k3' } });
    fireEvent.click(within(panel).getByTestId('guild-hand-to-btn'));
    await waitFor(() =>
      expect(api.find('POST', '/api/hermes/gateway/sessions/sess_v1/recruit')[0]?.body).toEqual({ mode: 'hand_to', agent_id: 'k3' }),
    );

    fireEvent.click(within(panel).getByTestId('guild-recruit-new'));
    const forge = await screen.findByTestId('knight-forge-modal');
    expect(api.find('POST', '/api/hermes/gateway/sessions/sess_v1/recruit')[1]?.body).toEqual({ mode: 'new_knight' });
    expect((within(forge).getByTestId('forge-name-input') as HTMLInputElement).value).toBe('Lisbon Guide');
    expect((within(forge).getByTestId('forge-archetype-select') as HTMLSelectElement).value).toBe('vanguard');
    expect(within(forge).getByTestId('forge-gender-female').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(forge).getByTestId('forge-cancel-btn'));

    fireEvent.click(within(panel).getByTestId('guild-end-btn'));
    fireEvent.click(within(panel).getByTestId('guild-end-confirm-btn'));
    await waitFor(() => expect(api.find('DELETE', '/api/hermes/gateway/sessions/sess_v1')).toHaveLength(1));
  });

  it('masks visitor titles and transcripts under the privacy mask', async () => {
    stubApi();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <PrivacyMaskProvider masked storageKey="">
          <KnightsPage />
        </PrivacyMaskProvider>
      </QueryClientProvider>,
    );
    const item = await screen.findByTestId('guild-visitor-sess_v1');
    expect(item.textContent).not.toContain('Lisbon');
    fireEvent.click(item);
    const panel = await screen.findByTestId('guild-visitor-panel');
    expect(within(panel).getByTestId('guild-visitor-title').textContent).not.toContain('Lisbon');
    await waitFor(() => expect(within(panel).getByTestId('guild-visitor-transcript').textContent).toContain('privacy mask'));
    expect(within(panel).getByTestId('guild-visitor-transcript').textContent).not.toContain('Alfama');
  });

  it('runs a council: convene, turns as they arrive, another round, conclude, edit and approve the deliverables', async () => {
    const api = stubApi();
    renderPage();
    fireEvent.click(await screen.findByTestId('guild-council-btn'));
    const modal = await screen.findByTestId('guild-council-modal');
    const convene = within(modal).getByTestId('guild-council-convene') as HTMLButtonElement;
    fireEvent.click(within(modal).getByTestId('guild-council-pick-sir-chronos'));
    fireEvent.change(within(modal).getByTestId('guild-council-topic'), { target: { value: 'Next quarter' } });
    expect(convene.disabled).toBe(true); // needs two knights
    fireEvent.click(within(modal).getByTestId('guild-council-pick-brann'));
    expect(convene.disabled).toBe(false);
    api.setCouncilTurns([{ agent_id: 'k1', agent_name: 'Sir Chronos', round: 1, content: 'Finish the Rust course first.' }]);
    fireEvent.click(convene);
    await waitFor(() => expect(api.find('POST', '/api/guild/council')[0]?.body).toEqual({ agent_ids: ['k1', 'k3'], topic: 'Next quarter', rounds: 2 }));
    await waitFor(() => expect(within(modal).getByTestId('guild-council-turns').textContent).toContain('Finish the Rust course first.'));
    // Members gather at the council table (unless waiting at the shrine).
    expect(screen.getByTestId('guild-hall-roster').querySelector('[data-knight-id="k3"]')?.getAttribute('data-zone')).toBe('council');

    api.setCouncilTurns([
      { agent_id: 'k1', agent_name: 'Sir Chronos', round: 1, content: 'Finish the Rust course first.' },
      { agent_id: 'k3', agent_name: 'Brann', round: 2, content: 'Agreed, then the vault.' },
    ]);
    fireEvent.click(within(modal).getByTestId('guild-council-round'));
    await waitFor(() => expect(api.find('POST', '/api/guild/council/c1/round')).toHaveLength(1));
    await waitFor(() => expect(within(modal).getByTestId('guild-council-turns').textContent).toContain('Agreed, then the vault.'));

    fireEvent.click(within(modal).getByTestId('guild-council-conclude'));
    const titleInput = (await within(modal).findByTestId('guild-deliverable-title-0')) as HTMLInputElement;
    expect(titleInput.value).toBe('Finish the Rust course');
    fireEvent.change(titleInput, { target: { value: 'Finish Rust by March' } });
    fireEvent.click(within(modal).getByTestId('guild-council-approve'));
    await waitFor(() =>
      expect(api.find('POST', '/api/guild/council/c1/approve')[0]?.body).toEqual({
        deliverables: [{ agent_id: 'k3', title: 'Finish Rust by March', input: 'Finish the Rust course by March' }],
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('guild-council-modal')).toBeNull());
  });

  it('forges a champion: briefing and tools policy appear with the toggle, then create + promote', async () => {
    const api = stubApi();
    renderPage();
    fireEvent.click(await screen.findByTestId('forge-knight-btn'));
    const forge = await screen.findByTestId('knight-forge-modal');
    expect(within(forge).getByTestId('forge-policy-guild-note').textContent).toContain('guild policy');
    expect(within(forge).queryByTestId('forge-briefing-textarea')).toBeNull();

    fireEvent.change(within(forge).getByTestId('forge-name-input'), { target: { value: 'Ser Quill' } });
    expect((within(forge).getByTestId('forge-slug-input') as HTMLInputElement).value).toBe('ser-quill');
    fireEvent.click(within(forge).getByTestId('forge-gender-female'));
    fireEvent.click(within(forge).getByTestId('forge-champion-toggle'));
    fireEvent.change(within(forge).getByTestId('forge-briefing-textarea'), { target: { value: 'Own the finance reviews.' } });
    fireEvent.click(within(forge).getByTestId('forge-policy-finance-approve'));
    fireEvent.click(within(forge).getByTestId('forge-submit-btn'));

    await waitFor(() => expect(api.find('POST', '/api/agents/k-new/promote')).toHaveLength(1));
    const created = api.find('POST', '/api/agents')[0]!.body;
    expect(created).toMatchObject({
      name: 'Ser Quill',
      slug: 'ser-quill',
      gender: 'female',
      knight_archetype: 'paladin',
      briefing: 'Own the finance reviews.',
    });
    expect(created.tools_policy['finance.*']).toBe('APPROVE');
    await waitFor(() => expect(screen.queryByTestId('knight-forge-modal')).toBeNull());
  });

  it('promotes and demotes from the forge only after confirming', async () => {
    const api = stubApi();
    renderPage();
    const brann = await selectKnight('brann');
    fireEvent.click(within(brann).getByTestId('edit-knight-btn'));
    let forge = await screen.findByTestId('knight-forge-modal');
    expect((within(forge).getByTestId('forge-slug-input') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(within(forge).getByTestId('forge-promote-btn'));
    expect(api.find('POST', '/api/agents/k3/promote')).toHaveLength(0);
    expect(within(forge).getByTestId('forge-promote-confirm').textContent).toContain('knight-brann');
    fireEvent.click(within(forge).getByTestId('forge-promote-confirm-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agents/k3/promote')).toHaveLength(1));
    fireEvent.click(within(forge).getByTestId('forge-cancel-btn'));

    const chronos = await selectKnight('sir-chronos');
    fireEvent.click(within(chronos).getByTestId('edit-knight-btn'));
    forge = await screen.findByTestId('knight-forge-modal');
    await waitFor(() => expect(within(forge).getByTestId('forge-name-input')).toHaveProperty('value', 'Sir Chronos'));
    // Champions edit their briefing and per-domain policy.
    expect((within(forge).getByTestId('forge-briefing-textarea') as HTMLTextAreaElement).value).toBe('Own the pulse.');
    expect(within(forge).getByTestId('forge-policy-todos-auto').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(forge).getByTestId('forge-demote-btn'));
    fireEvent.click(within(forge).getByTestId('forge-demote-confirm-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agents/k1/demote')).toHaveLength(1));
  });
  it('forge LOOK: picks an approved look for the archetype + gender, warns when shared, applies it on save', async () => {
    const api = stubApi();
    renderPage();
    const brann = await selectKnight('brann');
    fireEvent.click(within(brann).getByTestId('edit-knight-btn'));
    const forge = await screen.findByTestId('knight-forge-modal');
    const picker = await within(forge).findByTestId('forge-look-picker');
    // Brann is a male vanguard: only the approved male vanguard looks are offered.
    await waitFor(() =>
      expect(within(picker).getAllByRole('button').map((b) => b.dataset.testid)).toEqual([
        'forge-look-option-placeholder',
        'forge-look-option-look-v1',
        'forge-look-option-look-v2',
      ]),
    );
    expect(within(picker).getByTestId('forge-look-option-placeholder').getAttribute('aria-pressed')).toBe('true');
    expect(within(forge).getByTestId('forge-look-preview').getAttribute('data-look-asset')).toBe('placeholder');

    fireEvent.click(within(picker).getByTestId('forge-look-option-look-v1'));
    expect(within(forge).getByTestId('forge-look-shared-warning').textContent).toContain('Sir Chronos');
    fireEvent.click(within(picker).getByTestId('forge-look-option-look-v2'));
    expect(within(forge).queryByTestId('forge-look-shared-warning')).toBeNull();
    const preview = within(forge).getByTestId('forge-look-preview');
    expect(preview.getAttribute('data-look-asset')).toBe('look-v2');
    expect(preview.querySelector('[data-fui="pixel-sprite"]')?.getAttribute('data-sheet-url')).toBe('/api/game/assets/look-v2/sheet.png');

    // Switching gender re-filters the picker.
    fireEvent.click(within(forge).getByTestId('forge-gender-female'));
    await waitFor(() => expect(within(picker).getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['forge-look-option-placeholder', 'forge-look-option-look-vf']));
    expect(within(forge).getByTestId('forge-look-mismatch')).toBeTruthy();
    fireEvent.click(within(forge).getByTestId('forge-gender-male'));

    fireEvent.click(within(forge).getByTestId('forge-submit-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agents/k3/look')[0]?.body).toEqual({ asset_id: 'look-v2' }));
    expect(api.find('PUT', '/api/agents/k3')).toHaveLength(1);
  });

  it('forge LOOK: [GENERATE NEW LOOK] queues a 1-credit gallery job tied to the knight', async () => {
    const api = stubApi();
    renderPage();
    const brann = await selectKnight('brann');
    fireEvent.click(within(brann).getByTestId('edit-knight-btn'));
    const forge = await screen.findByTestId('knight-forge-modal');
    await waitFor(() => expect(within(forge).getByTestId('forge-look-cost').textContent).toContain('balance 2'));
    fireEvent.click(within(forge).getByTestId('forge-generate-look-btn'));
    await waitFor(() =>
      expect(api.find('POST', '/api/gallery/jobs')[0]?.body).toEqual({ count: 1, kind: 'knight', archetype: 'vanguard', gender: 'male', assign_to_agent_id: 'k3' }),
    );
    expect((await within(forge).findByTestId('forge-look-queued')).textContent).toContain('pending review in the Gallery');
    // Nothing assigned yet: the look waits for review.
    expect(api.find('POST', '/api/agents/k3/look')).toHaveLength(0);
  });

  it('forge LOOK for a new knight: the picked look and a generation apply after create', async () => {
    const api = stubApi();
    renderPage();
    fireEvent.click(await screen.findByTestId('forge-knight-btn'));
    const forge = await screen.findByTestId('knight-forge-modal');
    fireEvent.change(within(forge).getByTestId('forge-name-input'), { target: { value: 'Ser Quill' } });
    fireEvent.click(await within(forge).findByTestId('forge-look-option-look-p1'));
    await waitFor(() => expect((within(forge).getByTestId('forge-generate-look-btn') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(forge).getByTestId('forge-generate-look-btn'));
    expect(within(forge).getByTestId('forge-generate-look-btn').getAttribute('aria-pressed')).toBe('true');
    expect(within(forge).getByTestId('forge-look-after-note').textContent).toContain('pending review in the Gallery');
    expect(api.find('POST', '/api/gallery/jobs')).toHaveLength(0);
    fireEvent.click(within(forge).getByTestId('forge-submit-btn'));
    await waitFor(() => expect(api.find('POST', '/api/agents')).toHaveLength(1));
    await waitFor(() => expect(api.find('POST', '/api/agents/k-new/look')[0]?.body).toEqual({ asset_id: 'look-p1' }));
    await waitFor(() =>
      expect(api.find('POST', '/api/gallery/jobs')[0]?.body).toEqual({ count: 1, kind: 'knight', archetype: 'paladin', gender: 'male', assign_to_agent_id: 'k-new' }),
    );
  });
});
