import React, { useEffect, useRef } from 'react';
import { usePrivacyMask } from '@hermes/ui';
import type { GuildState, McpApproval } from '../guildTypes';
import { visitorLook, visitorTitle } from '../guildModel';
import { Portrait } from './Portrait';
import { QuestBoard } from './QuestBoard';
import { McpApprovalItem, RunShrineControls } from './Shrine';

export type OverviewSection = 'quests' | 'shrine' | 'visitors';

export interface GuildOverviewProps {
  state: GuildState;
  approvals: readonly McpApproval[];
  focus: OverviewSection | null;
  onSelectKnight: (id: string) => void;
  onSelectVisitor: (sessionId: string) => void;
}

/** The side panel with nothing selected: quest board, the shrine (everything awaiting you), visitors. */
export function GuildOverview({ state, approvals, focus, onSelectKnight, onSelectVisitor }: GuildOverviewProps): React.ReactElement {
  const { isMasked } = usePrivacyMask();
  const refs = {
    quests: useRef<HTMLDivElement | null>(null),
    shrine: useRef<HTMLDivElement | null>(null),
    visitors: useRef<HTMLDivElement | null>(null),
  };
  useEffect(() => {
    if (focus) refs[focus].current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps

  const waiting = state.knights.filter((k) => k.current_run?.pending_approval);
  const runOwner = new Map(state.knights.filter((k) => k.current_run).map((k) => [k.current_run!.id, k]));
  const shrineCount = waiting.length + approvals.length;

  return (
    <aside className="guild-panel" data-testid="guild-overview-panel" aria-label="Guild overview">
      <div className="guild-panel__head">
        <div className="guild-panel__title">
          <strong>GUILD LEDGER</strong>
          <span className="guild-panel__sub">Select a knight or visitor in the hall, or act from here.</span>
        </div>
      </div>
      <div className="guild-panel__scroll">
        <div className="guild-section" ref={refs.shrine} data-testid="guild-shrine-section">
          <span className="guild-section__title">
            <span>SHRINE // AWAITING YOU</span>
            {shrineCount > 0 && <span className="guild-badge">{shrineCount}</span>}
          </span>
          {shrineCount === 0 && <div className="guild-empty">Nothing waits on you.</div>}
          {waiting.map((k) => (
            <div key={k.id} className="guild-section">
              <RunShrineControls run={k.current_run!} knightName={k.name} />
              <button type="button" className="guild-btn guild-btn--small guild-btn--ghost" onClick={() => onSelectKnight(k.id)}>
                OPEN {k.name.toUpperCase()} →
              </button>
            </div>
          ))}
          {approvals.length > 0 && (
            <ul className="guild-list">
              {approvals.map((a) => (
                <McpApprovalItem key={a.id} approval={a} who={a.agent_run_id ? runOwner.get(a.agent_run_id)?.name : undefined} />
              ))}
            </ul>
          )}
        </div>

        <div className="guild-section" ref={refs.quests}>
          <span className="guild-section__title">
            <span>QUEST BOARD ({state.queue.length})</span>
            <span style={{ color: '#8A909E' }}>drag to reorder</span>
          </span>
          <QuestBoard quests={state.queue} />
        </div>

        <div className="guild-section" ref={refs.visitors} data-testid="guild-visitors-section">
          <span className="guild-section__title">TAVERN // VISITORS ({state.visitors.length})</span>
          {state.visitors.length === 0 ? (
            <div className="guild-empty">No visitors right now. Sessions from Telegram, the CLI or the browser show up here.</div>
          ) : (
            <ul className="guild-list">
              {state.visitors.map((v) => (
                <li key={v.session_id}>
                  <button type="button" className="guild-pick" style={{ width: '100%' }} data-testid={`guild-visitor-${v.session_id}`} onClick={() => onSelectVisitor(v.session_id)}>
                    <Portrait look={visitorLook(v)} size={32} alt="" />
                    <span className="guild-item__main">
                      <span className="guild-item__title">{visitorTitle(v, isMasked)}</span>
                      <span className="guild-item__meta">{(v.source || 'gateway').toLowerCase()}</span>
                    </span>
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
