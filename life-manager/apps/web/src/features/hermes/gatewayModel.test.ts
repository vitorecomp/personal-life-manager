import { describe, expect, it } from 'vitest';
import type { GatewaySessionView } from './api';
import {
  filterableSources,
  gatewayViewsToHermesViews,
  groupGatewaySessions,
  matchesGatewaySearch,
  newGatewayTurn,
  readGatewayMessages,
  reduceGatewayEvent,
  sourceMeta,
  turnToolCalls,
  type GatewayLiveTurn,
} from './gatewayModel';
import type { GatewayStreamEvent } from './gatewayStream';

function session(overrides: Partial<GatewaySessionView> & { id: string }): GatewaySessionView {
  return { pinned: false, archived: false, source: 'api_server', ...overrides };
}

function fold(events: GatewayStreamEvent[]): GatewayLiveTurn {
  return events.reduce(
    reduceGatewayEvent,
    newGatewayTurn({ localId: 't1', sessionId: 'api_1', userText: 'Plan my week', baselineCount: 4, nowMs: 0 }),
  );
}

describe('gatewayModel — sources, rail, transcript, live turn', () => {
  it('labels sources and keeps the known chat surfaces first in the filter', () => {
    expect(sourceMeta('api_server')).toEqual({ label: 'WEB/API', tone: 'amber' });
    expect(sourceMeta('telegram').label).toBe('TELEGRAM');
    expect(sourceMeta('matrix-bridge').label).toBe('MATRIX_BRIDGE');
    expect(sourceMeta(null).label).toBe('UNKNOWN');
    expect(filterableSources(['cli', 'discord', '', null, 'telegram'])).toEqual([
      'api_server',
      'telegram',
      'cli',
      'discord',
    ]);
  });

  it('groups gateway sessions by session_meta and activity, and searches title / preview / id', () => {
    const now = new Date('2026-11-30T15:00:00');
    const today = new Date(2026, 10, 30, 9, 0).toISOString();
    const lastWeek = new Date(now.getTime() - 3 * 86_400_000).toISOString();
    const groups = groupGatewaySessions(
      [
        session({ id: 'a', last_active: today, title: 'Groceries', preview: 'milk and eggs' }),
        session({ id: 'b', last_active: lastWeek, pinned: true, source: 'telegram' }),
        session({ id: 'c', last_active: today, folder: 'Knights' }),
        session({ id: 'd', started_at: lastWeek, archived: true }),
        session({ id: 'e', started_at: lastWeek, source: 'cli' }),
      ],
      now,
    );
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
    expect(byId.pinned?.sessions.map((s) => s.id)).toEqual(['b']);
    expect(byId.today?.sessions.map((s) => s.id)).toEqual(['a']);
    expect(byId.previous7?.sessions.map((s) => s.id)).toEqual(['e']);
    expect(byId.archive?.folders.map((f) => [f.name, f.sessions.map((s) => s.id)])).toEqual([
      ['Knights', ['c']],
      ['Archived', ['d']],
    ]);

    const s = session({ id: 'api_123', title: 'Groceries', preview: 'milk and eggs' });
    expect(matchesGatewaySearch(s, 'EGGS')).toBe(true);
    expect(matchesGatewaySearch(s, 'api_12')).toBe(true);
    expect(matchesGatewaySearch(s, 'taxes')).toBe(false);
    expect(matchesGatewaySearch(s, '  ')).toBe(true);
  });

  it('normalizes /messages rows: id order, content parts, tool calls and their results', () => {
    const views = readGatewayMessages([
      { id: 3, role: 'tool', tool_call_id: 'call_1', content: '{"open":2}' },
      { id: 1, role: 'user', content: [{ type: 'text', text: 'How many todos?' }], timestamp: 1764500000.5 },
      {
        id: 2,
        role: 'assistant',
        content: '',
        reasoning: 'Ask the todos tool',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'mcp__plm__todos_list', arguments: '{"status":"open"}' } },
        ],
      },
      { id: 4, role: 'assistant', content: 'You have **2** open todos.' },
    ]);
    expect(views.map((v) => v.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(views[0]?.content).toBe('How many todos?');
    expect(views[0]?.createdAt).toBe(new Date(1764500000500).toISOString());
    expect(views[1]?.toolCalls).toEqual([{ id: 'call_1', name: 'mcp__plm__todos_list', args: 'status="open"' }]);
    expect(views[1]?.reasoning).toBe('Ask the todos tool');
    expect(views[2]?.toolName).toBe('mcp__plm__todos_list');

    const hermesViews = gatewayViewsToHermesViews(views);
    expect(hermesViews.map((v) => v.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(hermesViews[1]?.toolCalls[0]).toMatchObject({ toolName: 'mcp__plm__todos_list', status: 'completed' });
    expect(hermesViews[1]?.thinking).toBe('Ask the todos tool');
  });

  it('folds the session chat SSE into a live turn (deltas, commentary, reasoning, tools, approval, usage)', () => {
    const turn = fold([
      { event: 'run.started', data: { run_id: 'run_abc', user_message: { role: 'user', content: 'Plan my week' } } },
      { event: 'message.started', data: { message: { id: 'msg_1', role: 'assistant' } } },
      { event: 'tool.progress', data: { tool_name: '_thinking', delta: 'Check the todos ' } },
      { event: 'tool.progress', data: { tool_name: '_thinking', delta: 'first.' } },
      { event: 'assistant.delta', data: { delta: 'Let me look at your todos.' } },
      { event: 'assistant.commentary', data: { text: 'Let me look at your todos.', already_streamed: true } },
      { event: 'tool.started', data: { tool_name: 'mcp__plm__todos_list', preview: 'Listing todos', args: { status: 'open' } } },
      { event: 'tool.started', data: { tool_name: 'terminal', preview: 'rm -rf /tmp/x' } },
      { event: 'approval.request', data: { run_id: 'run_abc', command: 'rm -rf /tmp/x', description: 'Dangerous command', choices: ['once', 'session', 'deny'], seq: 9 } },
      { event: 'tool.completed', data: { tool_name: 'mcp__plm__todos_list', preview: '2 open' } },
      { event: 'tool.failed', data: { tool_name: 'terminal', preview: 'denied' } },
      { event: 'assistant.delta', data: { delta: 'You have ' } },
      { event: 'assistant.delta', data: { delta: '2 open todos.' } },
      { event: 'something.new', data: {} },
      { event: 'assistant.completed', data: { content: 'You have 2 open todos.' } },
      { event: 'run.completed', data: { usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 } } },
      { event: 'done', data: {} },
    ]);

    expect(turn.runId).toBe('run_abc');
    expect(turn.messageId).toBe('msg_1');
    expect(turn.phase).toBe('streaming');
    expect(turn.reasoning).toBe('Check the todos first.');
    expect(turn.commentary).toEqual(['Let me look at your todos.']);
    expect(turn.text).toBe('You have 2 open todos.');
    expect(turn.tools.map((t) => [t.tool, t.status, t.preview])).toEqual([
      ['mcp__plm__todos_list', 'completed', '2 open'],
      ['terminal', 'failed', 'denied'],
    ]);
    expect(turn.tools[0]?.args).toBe('status="open"');
    expect(turn.approvals).toEqual([
      {
        key: 'run_abc-9',
        runId: 'run_abc',
        command: 'rm -rf /tmp/x',
        description: 'Dangerous command',
        choices: ['once', 'session', 'deny'],
      },
    ]);
    expect(turn.runStatus).toBe('completed');
    expect(turn.usage).toEqual({ inputTokens: 120, outputTokens: 30, totalTokens: 150 });
    expect(turn.unknownEvents).toBe(1);
    expect(turn.error).toBeNull();
    expect(turnToolCalls(turn).map((t) => t.status)).toEqual(['completed', 'failed']);
  });

  it('keeps streamed text when the completion is empty and records errors and failed runs', () => {
    const partial = fold([
      { event: 'assistant.delta', data: { delta: 'Half an answer' } },
      { event: 'assistant.completed', data: { content: '' } },
      { event: 'error', data: { message: 'provider quota exceeded' } },
    ]);
    expect(partial.text).toBe('Half an answer');
    expect(partial.error).toBe('provider quota exceeded');

    const failed = fold([{ event: 'run.failed', data: { error: 'iteration budget' } }]);
    expect(failed.runStatus).toBe('failed');
    expect(failed.error).toBe('iteration budget');

    const queued = fold([{ event: 'run.queued', data: { status: 'queued' } }]);
    expect(queued.runStatus).toBe('queued');
    expect(queued.error).toBeNull();
  });
});
