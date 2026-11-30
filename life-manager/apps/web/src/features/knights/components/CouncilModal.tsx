import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { approveCouncil, concludeCouncil, councilAnotherRound, getCouncil, startCouncil } from '../api';
import type { Council, CouncilDeliverable, GuildKnight } from '../guildTypes';
import { CHAMPION_GOLD, knightLook } from '../guildModel';
import { useGuildAction } from '../hooks/useGuildActions';
import { Portrait } from './Portrait';

export const COUNCIL_POLL_MS = 2000;
export const COUNCIL_MIN = 2;
export const COUNCIL_MAX = 4;

export interface CouncilModalProps {
  open: boolean;
  knights: readonly GuildKnight[];
  council: Council | null;
  onCouncilChange: (council: Council | null) => void;
  onClose: () => void;
}

function normalizeDeliverables(raw: readonly unknown[]): CouncilDeliverable[] {
  return raw.map((d) => {
    const o = (d && typeof d === 'object' ? d : { title: String(d) }) as Record<string, unknown>;
    const input = String(o.input ?? o.description ?? o.quest ?? o.title ?? '');
    return {
      agent_id: (o.agent_id ?? o.knight_id ?? null) as string | null,
      title: String(o.title ?? o.summary ?? input.split('\n')[0] ?? ''),
      input,
    };
  });
}

/**
 * The council: 2–4 knights deliberate on a topic. Turns arrive as the backend runs them (polled);
 * [ANOTHER ROUND] asks for more, [CONCLUDE] drafts deliverables, which you edit and [APPROVE] into
 * quests (the minutes go to the vault).
 */
export function CouncilModal({ open, knights, council, onCouncilChange, onClose }: CouncilModalProps): React.ReactElement | null {
  const { busy, run } = useGuildAction();
  const [picked, setPicked] = useState<string[]>([]);
  const [topic, setTopic] = useState('');
  const [rounds, setRounds] = useState(2);
  const [deliverables, setDeliverables] = useState<CouncilDeliverable[] | null>(null);

  const councilQuery = useQuery({
    queryKey: ['guild-council', council?.id],
    enabled: open && Boolean(council?.id),
    queryFn: () => getCouncil(council!.id),
    refetchInterval: (q) => {
      const status = (q.state.data as Council | undefined)?.status ?? council?.status;
      return status === 'approved' || status === 'concluded' || status === 'failed' ? false : COUNCIL_POLL_MS;
    },
  });
  const live = councilQuery.data ?? council;

  useEffect(() => {
    if (councilQuery.data && council && councilQuery.data !== council) onCouncilChange({ ...council, ...councilQuery.data });
  }, [councilQuery.data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!council) setDeliverables(null);
    else if (deliverables === null && council.deliverables && council.deliverables.length > 0) {
      setDeliverables(normalizeDeliverables(council.deliverables));
    }
  }, [council]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = useMemo(() => new Map(knights.map((k) => [k.id, k])), [knights]);
  const members = (live?.agent_ids ?? []).map((id) => byId.get(id)).filter((k): k is GuildKnight => Boolean(k));
  const turnsByRound = useMemo(() => {
    const groups = new Map<number, Council['turns']>();
    for (const t of live?.turns ?? []) {
      const r = Number(t.round) || 1;
      groups.set(r, [...(groups.get(r) ?? []), t]);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [live?.turns]);

  if (!open) return null;

  const toggle = (id: string) =>
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= COUNCIL_MAX ? cur : [...cur, id]));

  const convene = async () => {
    const created = await run('convene', () => startCouncil({ agent_ids: picked, topic: topic.trim(), rounds }), 'The council convenes.');
    if (created) {
      onCouncilChange(created);
      setDeliverables(null);
    }
  };

  const updateDeliverable = (i: number, patch: Partial<CouncilDeliverable>) =>
    setDeliverables((cur) => (cur ? cur.map((d, j) => (j === i ? { ...d, ...patch } : d)) : cur));

  return (
    <div className="guild-modal" role="dialog" aria-modal="true" aria-label="Council" data-testid="guild-council-modal">
      <div className="guild-modal__box" style={{ maxWidth: 860 }}>
        <div className="guild-modal__head">
          <div>
            <span className="guild-header__code">COUNCIL TABLE // DELIBERATION</span>
            <h2>{live ? live.topic || 'Council in session' : 'Convene a council'}</h2>
          </div>
          <div className="guild-row">
            {live && <span className="guild-chip" data-testid="guild-council-status">{String(live.status).toUpperCase()}</span>}
            <button type="button" className="guild-btn" data-testid="guild-council-close" onClick={onClose}>
              [✕ CLOSE]
            </button>
          </div>
        </div>

        {!live && (
          <>
            <fieldset className="guild-fieldset">
              <legend>
                MEMBERS ({picked.length}/{COUNCIL_MAX}, at least {COUNCIL_MIN})
              </legend>
              <div className="guild-grid-2">
                {knights.map((k) => {
                  const on = picked.includes(k.id);
                  return (
                    <button
                      key={k.id}
                      type="button"
                      className="guild-pick"
                      aria-pressed={on}
                      disabled={!on && picked.length >= COUNCIL_MAX}
                      data-testid={`guild-council-pick-${k.slug}`}
                      onClick={() => toggle(k.id)}
                    >
                      <Portrait look={knightLook(k)} size={40} alt="" />
                      <span className="guild-item__main">
                        <span className="guild-item__title">
                          {k.is_champion && <span style={{ color: CHAMPION_GOLD }}>◆ </span>}
                          {k.name}
                        </span>
                        <span className="guild-item__meta">{k.archetype.replace('_', '-')}</span>
                      </span>
                      <span aria-hidden="true">{on ? '☑' : '☐'}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <label className="guild-label">
              TOPIC
              <textarea
                className="guild-textarea"
                data-testid="guild-council-topic"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                rows={3}
                placeholder="e.g. Plan the next quarter's learning goals around the open courses"
              />
            </label>
            <div className="guild-row" style={{ justifyContent: 'space-between' }}>
              <label className="guild-label" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                ROUNDS
                <select className="guild-select" style={{ width: 72 }} data-testid="guild-council-rounds" value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="guild-btn guild-btn--primary"
                data-testid="guild-council-convene"
                disabled={picked.length < COUNCIL_MIN || !topic.trim() || busy !== null}
                onClick={() => void convene()}
              >
                [⚑ CONVENE]
              </button>
            </div>
          </>
        )}

        {live && (
          <>
            <div className="guild-row">
              {members.map((k) => (
                <span key={k.id} className="guild-chip">
                  {k.is_champion ? '◆ ' : ''}
                  {k.name}
                </span>
              ))}
            </div>
            <div className="guild-section" data-testid="guild-council-turns" aria-live="polite">
              {turnsByRound.length === 0 && <div className="guild-empty">The knights take their seats… the first turns appear here as they speak.</div>}
              {turnsByRound.map(([round, turns]) => (
                <div key={round} className="guild-section">
                  <span className="guild-section__title">ROUND {round}</span>
                  {turns.map((t, i) => (
                    <div key={t.id ?? `${round}-${i}`} className="guild-turn" data-testid="guild-council-turn" style={{ borderLeftColor: byId.get(t.agent_id)?.crest_color ?? '#F87C18' }}>
                      <span className="guild-turn__who">{t.agent_name || byId.get(t.agent_id)?.name || 'Knight'}</span>
                      <span className="guild-line">{t.content}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {deliverables === null ? (
              <div className="guild-row" style={{ justifyContent: 'space-between' }}>
                <button type="button" className="guild-btn guild-btn--ghost" data-testid="guild-council-dismiss" onClick={() => onCouncilChange(null)}>
                  [DISMISS COUNCIL]
                </button>
                <div className="guild-row">
                  <button
                    type="button"
                    className="guild-btn"
                    data-testid="guild-council-round"
                    disabled={busy !== null}
                    onClick={async () => {
                      const next = await run('round', () => councilAnotherRound(live.id), 'Another round begins.');
                      if (next) onCouncilChange({ ...live, ...next, turns: next.turns.length > 0 ? next.turns : live.turns });
                      void councilQuery.refetch();
                    }}
                  >
                    [↻ ANOTHER ROUND]
                  </button>
                  <button
                    type="button"
                    className="guild-btn guild-btn--primary"
                    data-testid="guild-council-conclude"
                    disabled={busy !== null || (live.turns ?? []).length === 0}
                    onClick={async () => {
                      const list = await run('conclude', () => concludeCouncil(live.id), 'The council drafted its deliverables.');
                      if (list) setDeliverables(normalizeDeliverables(list));
                    }}
                  >
                    [✓ CONCLUDE]
                  </button>
                </div>
              </div>
            ) : (
              <fieldset className="guild-fieldset" data-testid="guild-council-deliverables">
                <legend>DELIVERABLES → QUESTS</legend>
                {deliverables.length === 0 && <div className="guild-empty">No deliverables. Add one or dismiss the council.</div>}
                {deliverables.map((d, i) => (
                  <div key={i} className="guild-section" style={{ borderBottom: '1px solid #262830', paddingBottom: 8 }}>
                    <div className="guild-row" style={{ flexWrap: 'nowrap' }}>
                      <input
                        className="guild-input"
                        aria-label={`Deliverable ${i + 1} title`}
                        data-testid={`guild-deliverable-title-${i}`}
                        value={d.title}
                        onChange={(e) => updateDeliverable(i, { title: e.target.value })}
                      />
                      <select
                        className="guild-select"
                        style={{ width: 180 }}
                        aria-label={`Deliverable ${i + 1} knight`}
                        data-testid={`guild-deliverable-knight-${i}`}
                        value={d.agent_id ?? ''}
                        onChange={(e) => updateDeliverable(i, { agent_id: e.target.value || null })}
                      >
                        <option value="">Any member</option>
                        {(members.length > 0 ? members : knights).map((k) => (
                          <option key={k.id} value={k.id}>
                            {k.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="guild-btn guild-btn--icon guild-btn--danger"
                        aria-label={`Remove deliverable ${i + 1}`}
                        data-testid={`guild-deliverable-remove-${i}`}
                        onClick={() => setDeliverables(deliverables.filter((_, j) => j !== i))}
                      >
                        ✕
                      </button>
                    </div>
                    <textarea
                      className="guild-textarea"
                      aria-label={`Deliverable ${i + 1} quest`}
                      data-testid={`guild-deliverable-input-${i}`}
                      value={d.input}
                      onChange={(e) => updateDeliverable(i, { input: e.target.value })}
                      rows={2}
                    />
                  </div>
                ))}
                <div className="guild-row" style={{ justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="guild-btn"
                    data-testid="guild-deliverable-add"
                    onClick={() => setDeliverables([...deliverables, { agent_id: members[0]?.id ?? null, title: '', input: '' }])}
                  >
                    [+ ADD]
                  </button>
                  <button
                    type="button"
                    className="guild-btn guild-btn--primary"
                    data-testid="guild-council-approve"
                    disabled={busy !== null || deliverables.length === 0 || deliverables.some((d) => !d.input.trim() && !d.title.trim())}
                    onClick={async () => {
                      const clean = deliverables.map((d) => ({ ...d, title: d.title.trim() || d.input.trim().split('\n')[0]!, input: d.input.trim() || d.title.trim() }));
                      const ok = await run('approve', () => approveCouncil(live.id, clean), `${clean.length} quest(s) queued; minutes written to the vault.`);
                      if (ok !== undefined) {
                        onCouncilChange(null);
                        onClose();
                      }
                    }}
                  >
                    [✓ APPROVE]
                  </button>
                </div>
              </fieldset>
            )}
          </>
        )}
      </div>
    </div>
  );
}
