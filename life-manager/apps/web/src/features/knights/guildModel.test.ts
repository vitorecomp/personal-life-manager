import { describe, expect, it } from 'vitest';
import { KNIGHT_PLACEHOLDERS, VISITOR_PLACEHOLDERS } from '@hermes/ui';
import {
  activityVerb,
  bannerCrests,
  domainPolicyMode,
  formatElapsed,
  knightLook,
  liveElapsed,
  moveItem,
  setDomainPolicy,
  validateForgeInput,
  visitorLook,
  visitorTitle,
} from './guildModel';
import { EMPTY_TRANSCRIPT, applyChatEvent, applyRunEvent, messageText, parseSse, prettyToolName } from './live/transcript';

const knight = { id: 'k1', current_run: { id: 'r1', status: 'running' as const, started_at: '' } };
const act = (kind: string, extra: Record<string, unknown> = {}) => ({
  run_id: 'r1',
  agent_id: 'k1',
  kind,
  receivedAt: 1000,
  ...extra,
});

describe('activity verbs', () => {
  it('turn the latest activity of the current run into the bubble phrase', () => {
    expect(activityVerb(knight, act('tool_started', { verb: 'Searching vault…' }), 2000)).toBe('Searching vault…');
    expect(activityVerb(knight, act('tool_completed'), 2000)).toBe('Thinking…');
    expect(activityVerb(knight, act('message'), 2000)).toBe('Writing…');
    expect(activityVerb(knight, act('approval_requested'), 2000)).toBe('Needs approval');
    expect(activityVerb(knight, act('steered'), 2000)).toBe('Changing course…');
  });

  it('fall back to Working… for another run, another knight or stale activity', () => {
    expect(activityVerb(knight, undefined, 2000)).toBe('Working…');
    expect(activityVerb(knight, act('tool_started', { verb: 'X', run_id: 'old' }), 2000)).toBe('Working…');
    expect(activityVerb(knight, act('tool_started', { verb: 'X', agent_id: 'k2' }), 2000)).toBe('Working…');
    expect(activityVerb(knight, act('tool_started', { verb: 'X' }), 1000 + 10 * 60_000)).toBe('Working…');
  });
});

describe('looks and labels', () => {
  it('uses the archetype/gender placeholder unless the knight has a generated look', () => {
    const base = { archetype: 'lore_warden' as const, gender: 'female' as const, crest_color: '#3d7bd9' };
    expect(knightLook(base)).toEqual({
      sheetUrl: KNIGHT_PLACEHOLDERS.lore_warden.female.sheetUrl,
      portraitUrl: KNIGHT_PLACEHOLDERS.lore_warden.female.portraitUrl,
      crest: '#3d7bd9',
    });
    expect(knightLook({ ...base, crest_color: 'nope' }).crest).toBe('#F87C18');
    expect(visitorLook({ look: 'scribe', gender: 'male' }).sheetUrl).toBe(VISITOR_PLACEHOLDERS.scribe.male.sheetUrl);
    expect(visitorLook({ look: 'scribe', gender: 'male' }).crest).toBeNull();
  });

  it('draws an assigned gallery look untinted, with the placeholder as fallback', () => {
    const base = { archetype: 'lore_warden' as const, gender: 'female' as const, crest_color: '#3d7bd9' };
    const ai = knightLook({ ...base, sprite_url: '/api/gallery/a1/sheet.png', portrait_url: '/api/gallery/a1/portrait.png' });
    expect(ai.sheetUrl).toBe('/api/gallery/a1/sheet.png');
    expect(ai.portraitUrl).toBe('/api/gallery/a1/portrait.png');
    // AI art has no crest greys: tinting it would recolour random pixels.
    expect(ai.crest).toBeNull();
    expect(ai.fallback?.sheetUrl).toBe(KNIGHT_PLACEHOLDERS.lore_warden.female.sheetUrl);
    expect(ai.fallback?.crest).toBe('#3d7bd9');
    // A built-in (code-drawn) gallery entry keeps the crest tint.
    expect(knightLook({ ...base, sprite_url: '/api/gallery/b1/sheet.png', look_builtin: true }).crest).toBe('#3d7bd9');

    const visitor = visitorLook({ look: 'courier', gender: 'female', sprite_url: '/api/gallery/v1/sheet.png', portrait_url: '/api/gallery/v1/portrait.png' });
    expect(visitor).toMatchObject({ sheetUrl: '/api/gallery/v1/sheet.png', portraitUrl: '/api/gallery/v1/portrait.png', crest: null });
    expect(visitor.fallback?.sheetUrl).toBe(VISITOR_PLACEHOLDERS.courier.female.sheetUrl);
  });

  it('masks visitor titles and orders banner crests champions first', () => {
    expect(visitorTitle({ title: 'Trip to Lisbon', source: 'telegram' }, false)).toBe('Trip to Lisbon');
    expect(visitorTitle({ title: 'Trip to Lisbon', source: 'telegram' }, true)).not.toContain('Lisbon');
    expect(visitorTitle({ title: null, source: 'cli' }, false)).toBe('CLI SESSION');
    expect(bannerCrests([{ crest_color: '#111111', is_champion: false }, { crest_color: '#222222', is_champion: true }])).toEqual(['#222222', '#111111']);
    expect(bannerCrests([]).length).toBeGreaterThan(0);
  });

  it('formats elapsed time and keeps it ticking while working', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(75)).toBe('1:15');
    expect(formatElapsed(3725)).toBe('1:02:05');
    expect(formatElapsed(null)).toBe('—');
    expect(liveElapsed({ elapsed_s: 10, state: 'working' }, 1000, 6000)).toBe(15);
    expect(liveElapsed({ elapsed_s: 10, state: 'idle' }, 1000, 6000)).toBe(10);
  });
});

describe('champion tools policy', () => {
  it('reads domains through their aliases and the wildcard', () => {
    expect(domainPolicyMode({ 'todos.*': 'AUTO' }, 'todos')).toBe('AUTO');
    expect(domainPolicyMode({ 'portfolio.*': 'READ' }, 'finance')).toBe('READ');
    expect(domainPolicyMode({ '*': 'APPROVE' }, 'goals')).toBe('APPROVE');
    expect(domainPolicyMode({}, 'goals')).toBe('NONE');
  });

  it('writes one domain as <domain>.* and drops its legacy keys', () => {
    const next = setDomainPolicy({ 'portfolio.*': 'READ', finance: 'READ', 'todos.*': 'AUTO' }, 'finance', 'APPROVE');
    expect(next).toEqual({ 'todos.*': 'AUTO', 'finance.*': 'APPROVE' });
    expect(setDomainPolicy(next, 'todos', 'NONE')).toEqual({ 'finance.*': 'APPROVE' });
    const expanded = setDomainPolicy({ '*': 'READ' }, 'goals', 'AUTO');
    expect(expanded['goals.*']).toBe('AUTO');
    expect(expanded['servers.*']).toBe('READ');
    expect('*' in expanded).toBe(false);
  });
});

describe('forge validation and reorder', () => {
  it('validates the forge input', () => {
    expect(validateForgeInput({ name: 'A', systemPrompt: 'B', crestColor: '#d94a4a', monthlyBudgetUsd: 5, dailyTokens: 128000 })).toEqual([]);
    const errors = validateForgeInput({ name: ' ', systemPrompt: '', crestColor: 'red', monthlyBudgetUsd: -1, dailyTokens: 10, cron: '* *' });
    expect(errors).toHaveLength(6);
  });

  it('moves an item within a list', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });
});

describe('run transcript', () => {
  it('streams deltas, tools, approvals and completion, and drops replayed events by seq', () => {
    let t = EMPTY_TRANSCRIPT;
    t = applyRunEvent(t, { event: 'message.delta', delta: 'Pulse ', seq: 1 });
    t = applyRunEvent(t, { event: 'message.delta', delta: 'ready', seq: 2 });
    t = applyRunEvent(t, { event: 'message.delta', delta: 'ready', seq: 2 }); // replay
    expect(t.entries).toHaveLength(1);
    expect(t.entries[0]).toMatchObject({ kind: 'assistant', text: 'Pulse ready', open: true });
    t = applyRunEvent(t, { event: 'tool.started', tool: 'mcp__plm__todos_list_tasks', preview: 'todos_list_tasks {}', tool_call_id: 'c1', seq: 3 });
    t = applyRunEvent(t, { event: 'tool.completed', tool: 'mcp__plm__todos_list_tasks', tool_call_id: 'c1', duration: 0.21, preview: '3 open tasks', seq: 4 });
    expect(t.entries[0]!.open).toBe(false);
    expect(t.entries[1]).toMatchObject({ kind: 'tool', tool: 'todos_list_tasks', done: true, failed: false });
    expect(t.entries[1]!.detail).toContain('3 open tasks');
    t = applyRunEvent(t, { event: 'approval.request', command: 'rm -rf build', description: 'Dangerous command', seq: 5 });
    expect(t.status).toBe('waiting_for_approval');
    t = applyRunEvent(t, { event: 'run.steered', message: 'faster', seq: 6 });
    t = applyRunEvent(t, { event: 'run.completed', output: 'Pulse ready.', seq: 7 });
    expect(t.finished).toBe(true);
    expect(t.status).toBe('completed');
    expect(t.entries.filter((e) => e.kind === 'assistant')).toHaveLength(1);
    expect(t.entries.map((e) => e.kind)).toEqual(['assistant', 'tool', 'approval', 'steer']);
  });

  it('shows the output of a finished run from its snapshot, and failures', () => {
    const snap = applyRunEvent(EMPTY_TRANSCRIPT, { event: 'run.snapshot', run: { status: 'completed', output_text: 'All done.' } });
    expect(snap.finished).toBe(true);
    expect(snap.entries[0]).toMatchObject({ kind: 'assistant', text: 'All done.' });
    const failed = applyRunEvent(EMPTY_TRANSCRIPT, { event: 'run.failed', error: 'boom' });
    expect(failed.entries[0]).toMatchObject({ kind: 'error', text: 'boom' });
  });

  it('applies the session chat stream events', () => {
    let t = applyChatEvent(EMPTY_TRANSCRIPT, 'assistant.delta', { delta: 'Hello ' });
    t = applyChatEvent(t, 'assistant.delta', { delta: 'there' });
    t = applyChatEvent(t, 'assistant.completed', { content: 'Hello there.' });
    t = applyChatEvent(t, 'done', {});
    expect(t.entries).toHaveLength(1);
    expect(t.entries[0]).toMatchObject({ text: 'Hello there.', open: false });
    expect(t.finished).toBe(true);
  });

  it('parses SSE frames across chunk boundaries', () => {
    const first = parseSse('event: assistant.delta\ndata: {"delta":"Hi"}\n\nevent: assistant.de');
    expect(first.frames).toEqual([{ event: 'assistant.delta', data: '{"delta":"Hi"}' }]);
    const second = parseSse(`${first.rest}lta\ndata: {"delta":"!"}\n\nid: 7\ndata: {"event":"message.delta"}\n\n: ping\n\n`);
    expect(second.frames).toEqual([
      { event: 'assistant.delta', data: '{"delta":"!"}' },
      { event: 'message', data: '{"event":"message.delta"}', id: '7' },
    ]);
    expect(second.rest).toBe('');
  });

  it('drops the MCP server prefix from tool names', () => {
    expect(prettyToolName('mcp__plm__todos_list_tasks')).toBe('todos_list_tasks');
    expect(prettyToolName('search_files')).toBe('search_files');
  });

  it('reads message content as text or parts', () => {
    expect(messageText('plain')).toBe('plain');
    expect(messageText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('a\nb');
    expect(messageText(null)).toBe('');
  });
});
