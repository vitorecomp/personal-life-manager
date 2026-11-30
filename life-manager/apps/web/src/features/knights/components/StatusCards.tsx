import React from 'react';
import type { GuildKnight } from '../guildTypes';
import { CHAMPION_GOLD, STATE_META, clampPct, formatElapsed, knightLook, liveElapsed } from '../guildModel';
import { Portrait } from './Portrait';

export function Meter({ label, pct, part, color }: { label: string; pct: number; part: string; color: string }): React.ReactElement {
  const value = Math.round(clampPct(pct));
  return (
    <span className="guild-meter" data-knight-part={part} title={`${label} ${value}% left`}>
      <span>{label}</span>
      <span className="guild-meter__track" role="meter" aria-label={`${label} left`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
        <span className="guild-meter__fill" style={{ display: 'block', width: `${value}%`, background: value <= 15 ? '#EB4511' : color }} />
      </span>
      <span className="guild-meter__pct">{value}%</span>
    </span>
  );
}

export function StateLight({ state }: { state: GuildKnight['state'] }): React.ReactElement {
  const meta = STATE_META[state] ?? STATE_META.idle;
  const pulse = state === 'working' || state === 'waiting';
  return (
    <span className={`guild-light${pulse ? ' guild-light--pulse' : ''}`} style={{ color: meta.color }} data-state={state}>
      <span className="guild-light__dot" aria-hidden="true" />
      {meta.label}
    </span>
  );
}

export interface StatusCardsProps {
  knights: readonly GuildKnight[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  fetchedAt: number;
  now: number;
}

/** One card per knight: portrait, quest, state light, elapsed, approvals, budget and token bars. */
export function StatusCards({ knights, selectedId, onSelect, fetchedAt, now }: StatusCardsProps): React.ReactElement {
  if (knights.length === 0) {
    return (
      <div className="guild-empty" data-testid="guild-cards-empty">
        No knights yet. Forge one to fill the barracks.
      </div>
    );
  }
  return (
    <div className="guild-cards" role="list" aria-label="Knights" data-testid="guild-status-cards">
      {knights.map((k) => {
        const selected = k.id === selectedId;
        const elapsed = liveElapsed(k, fetchedAt, now);
        const quest =
          k.current_quest_title ||
          (k.state === 'failed' ? (k.last_error ?? 'Last quest failed') : k.queued_quests > 0 ? `${k.queued_quests} quest(s) queued` : k.is_paused || !k.enabled ? 'Resting (paused)' : 'Resting');
        return (
          <button
            key={k.id}
            type="button"
            role="listitem"
            className={`guild-card${k.is_champion ? ' guild-card--champion' : ''}${selected ? ' guild-card--selected' : ''}`}
            aria-pressed={selected}
            aria-label={`${k.name}${k.is_champion ? ', champion' : ''}, ${STATE_META[k.state]?.label ?? k.state}`}
            data-testid={`guild-card-${k.slug}`}
            data-archetype={k.archetype}
            data-champion={k.is_champion ? 'true' : 'false'}
            onClick={() => onSelect(k.id)}
          >
            <Portrait look={knightLook(k)} alt={`${k.name} portrait`} />
            <span className="guild-card__body">
              <span className="guild-card__row">
                <span className="guild-card__name">
                  {k.is_champion && (
                    <span className="guild-card__diamond" aria-hidden="true" style={{ color: CHAMPION_GOLD }}>
                      ◆
                    </span>
                  )}
                  {k.name}
                </span>
                {k.pending_approvals > 0 && (
                  <span className="guild-badge" title="Waiting on your approval" data-testid={`guild-card-approvals-${k.slug}`}>
                    ⚑{k.pending_approvals}
                  </span>
                )}
              </span>
              <span className="guild-card__row">
                <StateLight state={k.state} />
                <span className="guild-mono" style={{ fontSize: 12, color: '#8A909E' }} data-testid={`guild-card-elapsed-${k.slug}`}>
                  {k.state === 'working' || k.state === 'waiting' ? formatElapsed(elapsed) : ''}
                </span>
              </span>
              <span className="guild-card__quest" title={quest}>
                {quest}
              </span>
              <Meter label="BUDGET" pct={k.budget_left_pct} part="budget-bar" color="#A8F040" />
              <Meter label="TOKENS" pct={k.tokens_left_pct} part="tokens-bar" color="#2CE5F2" />
            </span>
          </button>
        );
      })}
    </div>
  );
}
