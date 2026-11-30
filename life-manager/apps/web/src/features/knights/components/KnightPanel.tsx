import React, { useMemo, useState } from 'react';
import { enqueueQuest, steerRun, stopRun, updateAgent } from '../api';
import type { AgentQuest, GuildKnight, KnightActivity, McpApproval } from '../guildTypes';
import { TERMINAL_RUN_STATUSES } from '../guildTypes';
import { CHAMPION_GOLD, STATE_META, activityVerb, formatElapsed, knightLook, liveElapsed } from '../guildModel';
import { useKnightRuns } from '../hooks/useGuildData';
import { useGuildAction } from '../hooks/useGuildActions';
import { useRunStream } from '../hooks/useLiveStreams';
import { Portrait } from './Portrait';
import { QuestBoard } from './QuestBoard';
import { McpApprovalItem, RunShrineControls } from './Shrine';
import { Meter, StateLight } from './StatusCards';
import { TranscriptView } from './TranscriptView';

const ARCHETYPE_LABEL: Record<string, string> = {
  paladin: 'Paladin',
  vanguard: 'Vanguard',
  lore_warden: 'Lore-Warden',
  inquisitor: 'Inquisitor',
  artificer: 'Artificer',
};

function timeAgo(iso: string | null | undefined, now: number): string {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function hermesSessionHref(sessionId: string): string {
  return `/hermes?session=${encodeURIComponent(sessionId)}`;
}

export interface KnightPanelProps {
  knight: GuildKnight;
  queue: readonly AgentQuest[];
  approvals: readonly McpApproval[];
  activity: KnightActivity | undefined;
  fetchedAt: number;
  now: number;
  onClose: () => void;
  onEdit: () => void;
}

/**
 * A knight's side panel: shrine answers, the current quest with its live transcript, the message box
 * (steer the running quest or queue a new one), stop, queued quests and history.
 */
export function KnightPanel({ knight, queue, approvals, activity, fetchedAt, now, onClose, onEdit }: KnightPanelProps): React.ReactElement {
  const { busy, run } = useGuildAction();
  const runsQuery = useKnightRuns(knight.id);
  const [message, setMessage] = useState('');
  const [viewRunId, setViewRunId] = useState<string | null>(null);
  const current = knight.current_run ?? null;
  const active = Boolean(current && !TERMINAL_RUN_STATUSES.includes(current.status));
  const history = useMemo(() => (runsQuery.data ?? []).filter((r) => r.id !== current?.id).slice(0, 8), [runsQuery.data, current?.id]);
  const streamRunId = viewRunId ?? current?.id ?? history[0]?.id ?? null;
  const transcript = useRunStream(streamRunId);
  const sessionId = current?.gateway_session_id ?? history.find((r) => r.id === streamRunId)?.gateway_session_id ?? null;
  const paused = knight.is_paused || !knight.enabled;
  const mine = queue.filter((q) => q.agent_id === knight.id);
  const elapsed = liveElapsed(knight, fetchedAt, now);

  const steer = () =>
    current &&
    run('steer', () => steerRun(current.id, message.trim()), `Steered ${knight.name}.`).then((r) => {
      if (r !== undefined) setMessage('');
    });
  const queueQuest = () =>
    run('queue', () => enqueueQuest(knight.id, { input: message.trim() }), `Quest queued for ${knight.name}.`).then((r) => {
      if (r !== undefined) setMessage('');
    });

  return (
    <aside className="guild-panel" data-testid="guild-knight-panel" aria-label={`${knight.name} panel`}>
      <div className="guild-panel__head" style={knight.is_champion ? { boxShadow: `inset 0 -2px 0 ${CHAMPION_GOLD}` } : undefined}>
        <Portrait look={knightLook(knight)} size={64} alt={`${knight.name} portrait`} />
        <div className="guild-panel__title">
          <strong data-testid="guild-panel-name">
            {knight.is_champion && <span style={{ color: CHAMPION_GOLD }}>◆ </span>}
            {knight.name}
          </strong>
          <span className="guild-panel__sub">
            {ARCHETYPE_LABEL[knight.archetype] ?? knight.archetype} · {knight.gender} · {knight.is_champion ? `champion (${knight.hermes_profile ?? 'own profile'})` : 'guild policy'}
          </span>
          <span className="guild-row">
            <StateLight state={knight.state} />
            {(knight.state === 'working' || knight.state === 'waiting') && (
              <span className="guild-panel__sub">{formatElapsed(elapsed)}</span>
            )}
          </span>
        </div>
        <button type="button" className="guild-btn guild-btn--icon guild-btn--ghost" aria-label="Close panel" data-testid="guild-panel-close" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="guild-panel__scroll">
        <div className="guild-row">
          <button type="button" className="guild-btn" data-testid="edit-knight-btn" onClick={onEdit}>
            [✎ FORGE]
          </button>
          <button
            type="button"
            className="guild-btn"
            data-testid="toggle-pause-knight-btn"
            disabled={busy !== null}
            onClick={() =>
              // The API has no is_paused field: a knight rests while disabled (or out of budget).
              run('pause', () => updateAgent(knight.id, { enabled: paused }), paused ? `${knight.name} is back on duty.` : `${knight.name} rests in the barracks.`)
            }
          >
            {paused ? '[▶ RESUME]' : '[❚❚ PAUSE]'}
          </button>
          {active && current && (
            <button type="button" className="guild-btn guild-btn--danger" data-testid="guild-stop-btn" disabled={busy !== null} onClick={() => run('stop', () => stopRun(current.id), `Stopping ${knight.name}…`)}>
              [■ STOP]
            </button>
          )}
        </div>
        <div className="guild-section">
          <Meter label="BUDGET" pct={knight.budget_left_pct} part="budget-bar" color="#A8F040" />
          <Meter label="TOKENS" pct={knight.tokens_left_pct} part="tokens-bar" color="#2CE5F2" />
        </div>

        {(current?.pending_approval || approvals.length > 0) && (
          <div className="guild-section" data-testid="guild-panel-shrine">
            {current?.pending_approval && <RunShrineControls run={current} knightName={knight.name} />}
            {approvals.length > 0 && (
              <ul className="guild-list">
                {approvals.map((a) => (
                  <McpApprovalItem key={a.id} approval={a} />
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="guild-section">
          <span className="guild-section__title">
            <span>{viewRunId ? 'PAST QUEST' : active ? 'CURRENT QUEST' : 'LAST QUEST'}</span>
            {sessionId && (
              <a className="guild-link" href={hermesSessionHref(sessionId)} data-testid="guild-open-hermes">
                OPEN IN HERMES ↗
              </a>
            )}
          </span>
          {active && !viewRunId && (
            <span className="guild-panel__sub" data-testid="guild-current-quest">
              {knight.current_quest_title || 'Quest in progress'} · {STATE_META[knight.state]?.label}
              {knight.state === 'working' ? ` · ${activityVerb(knight, activity, Date.now())}` : ''}
            </span>
          )}
          {viewRunId && (
            <button type="button" className="guild-btn guild-btn--small" onClick={() => setViewRunId(null)}>
              ← BACK TO {active ? 'CURRENT' : 'LATEST'}
            </button>
          )}
          <TranscriptView
            entries={transcript.entries}
            empty={streamRunId ? 'Waiting for the knight’s first words…' : 'No quests yet. Send one below.'}
            testId="guild-transcript"
          />
        </div>

        <div className="guild-section">
          <label className="guild-label" htmlFor="guild-message-input">
            MESSAGE {active ? '(steer the running quest, or queue a new one)' : '(queue a quest)'}
          </label>
          <textarea
            id="guild-message-input"
            className="guild-textarea"
            data-testid="guild-message-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && message.trim()) {
                e.preventDefault();
                void (active ? steer() : queueQuest());
              }
            }}
            placeholder={active ? 'e.g. Focus on overdue tasks first' : `What should ${knight.name} do?`}
            rows={3}
          />
          <div className="guild-row">
            <button
              type="button"
              className="guild-btn guild-btn--cyan"
              data-testid="guild-steer-btn"
              disabled={!active || !message.trim() || busy !== null || current?.status !== 'running'}
              title={active ? 'Inject the message into the running quest' : 'Nothing running to steer'}
              onClick={() => void steer()}
            >
              [↪ STEER]
            </button>
            <button
              type="button"
              className="guild-btn guild-btn--primary"
              data-testid="guild-queue-btn"
              disabled={!message.trim() || busy !== null}
              onClick={() => void queueQuest()}
            >
              [+ QUEUE]
            </button>
          </div>
        </div>

        <div className="guild-section">
          <span className="guild-section__title">QUEUED ({mine.length})</span>
          <QuestBoard quests={mine} showKnight={false} reorderable={false} testId="guild-knight-queue" />
        </div>

        <div className="guild-section">
          <span className="guild-section__title">HISTORY</span>
          {history.length === 0 ? (
            <div className="guild-empty">No finished quests yet.</div>
          ) : (
            <ul className="guild-list" data-testid="guild-knight-history">
              {history.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="guild-pick"
                    style={{ width: '100%' }}
                    aria-pressed={viewRunId === r.id}
                    data-testid={`guild-history-${r.id}`}
                    onClick={() => setViewRunId(r.id)}
                  >
                    <span style={{ color: r.status === 'completed' ? '#A8F040' : r.status === 'failed' ? '#EB4511' : '#8A909E', minWidth: 76 }}>
                      {String(r.status).toUpperCase()}
                    </span>
                    <span className="guild-item__title" style={{ flex: 1 }}>
                      {(r.output_text || r.error_message || 'No output').split('\n')[0]}
                    </span>
                    <span style={{ color: '#5D6270' }}>{timeAgo(r.finished_at ?? r.started_at, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </aside>
  );
}
