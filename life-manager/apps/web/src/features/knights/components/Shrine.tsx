import React, { useState } from 'react';
import { answerRunApproval, answerRunClarify, approveMcpApproval, rejectMcpApproval, type ApprovalChoice } from '../api';
import type { GuildRunBrief, McpApproval } from '../guildTypes';
import { useGuildAction } from '../hooks/useGuildActions';

const CHOICES: ReadonlyArray<{ choice: ApprovalChoice; label: string }> = [
  { choice: 'once', label: 'ONCE' },
  { choice: 'session', label: 'THIS SESSION' },
  { choice: 'always', label: 'ALWAYS' },
  { choice: 'deny', label: 'DENY' },
];

function text(v: unknown): string {
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v);
}

/** Answers the gateway's approval.request / clarify.request a knight's run waits on. */
export function RunShrineControls({ run, knightName }: { run: GuildRunBrief; knightName: string }): React.ReactElement | null {
  const { busy, run: act } = useGuildAction();
  const [answer, setAnswer] = useState('');
  const pending = run.pending_approval;
  if (!pending) return null;
  const ev = (pending.event ?? {}) as Record<string, unknown>;
  if (pending.kind === 'clarify') {
    const choices = Array.isArray(ev.choices) ? (ev.choices as unknown[]).map(text).filter(Boolean) : [];
    const send = (value: string) =>
      act('clarify', () => answerRunClarify(run.id, value), `Answered ${knightName}.`).then(() => setAnswer(''));
    return (
      <div className="guild-shrine" data-testid="guild-shrine-clarify">
        <span className="guild-section__title">SHRINE // {knightName.toUpperCase()} ASKS</span>
        <span className="guild-shrine__text">{text(ev.question || ev.prompt) || 'The knight has a question.'}</span>
        {choices.length > 0 && (
          <div className="guild-row">
            {choices.map((c) => (
              <button key={c} type="button" className="guild-btn guild-btn--small" disabled={busy !== null} onClick={() => send(c)}>
                {c}
              </button>
            ))}
          </div>
        )}
        <div className="guild-row" style={{ flexWrap: 'nowrap' }}>
          <input
            className="guild-input"
            aria-label="Answer"
            data-testid="guild-clarify-input"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && answer.trim()) send(answer.trim());
            }}
            placeholder="Your answer…"
          />
          <button type="button" className="guild-btn guild-btn--primary" data-testid="guild-clarify-send" disabled={!answer.trim() || busy !== null} onClick={() => send(answer.trim())}>
            [ANSWER]
          </button>
        </div>
      </div>
    );
  }
  const offered = Array.isArray(ev.choices) ? (ev.choices as unknown[]).map(text) : null;
  const choices = offered ? CHOICES.filter((c) => offered.includes(c.choice)) : CHOICES;
  return (
    <div className="guild-shrine" data-testid="guild-shrine-approval">
      <span className="guild-section__title">SHRINE // {knightName.toUpperCase()} ASKS PERMISSION</span>
      <span className="guild-shrine__text">{text(ev.description) || 'The knight wants to run a guarded action.'}</span>
      {Boolean(ev.command) && <code className="guild-shrine__text" style={{ color: '#F6F6F4' }}>{text(ev.command)}</code>}
      <div className="guild-row">
        {(choices.length > 0 ? choices : CHOICES).map((c) => (
          <button
            key={c.choice}
            type="button"
            className={`guild-btn guild-btn--small${c.choice === 'deny' ? ' guild-btn--danger' : c.choice === 'once' ? ' guild-btn--primary' : ''}`}
            data-testid={`guild-approval-${c.choice}`}
            disabled={busy !== null}
            onClick={() => act('approval', () => answerRunApproval(run.id, c.choice), `${c.label.toLowerCase()} — sent to ${knightName}.`)}
          >
            [{c.label}]
          </button>
        ))}
      </div>
    </div>
  );
}

function payloadSummary(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return text(payload);
  const entries = Object.entries(payload as Record<string, unknown>).slice(0, 4);
  return entries.map(([k, v]) => `${k}: ${text(v).slice(0, 60)}`).join(' · ');
}

/** An app MCP write waiting on the operator (shared guild identity or a champion's token). */
export function McpApprovalItem({ approval, who }: { approval: McpApproval; who?: string }): React.ReactElement {
  const { busy, run } = useGuildAction();
  return (
    <li className="guild-shrine" data-testid={`guild-mcp-approval-${approval.id}`}>
      <span className="guild-section__title">
        <span>MCP // {approval.tool_name}</span>
        {who && <span style={{ color: '#8A909E' }}>{who}</span>}
      </span>
      <span className="guild-shrine__text">{payloadSummary(approval.payload_json) || 'No arguments'}</span>
      <div className="guild-row">
        <button
          type="button"
          className="guild-btn guild-btn--small guild-btn--primary"
          data-testid={`guild-mcp-approve-${approval.id}`}
          disabled={busy !== null}
          onClick={() => run('approve', () => approveMcpApproval(approval.id), `Approved ${approval.tool_name}.`)}
        >
          [APPROVE]
        </button>
        <button
          type="button"
          className="guild-btn guild-btn--small guild-btn--danger"
          data-testid={`guild-mcp-reject-${approval.id}`}
          disabled={busy !== null}
          onClick={() => run('reject', () => rejectMcpApproval(approval.id), `Denied ${approval.tool_name}.`)}
        >
          [DENY]
        </button>
      </div>
    </li>
  );
}
