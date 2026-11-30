import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePrivacyMask } from '@hermes/ui';
import type { Council, KnightDraft } from './guildTypes';
import { knightLook } from './guildModel';
import { useGuildData, useNow, usePageVisible } from './hooks/useGuildData';
import { GuildNotifyContext, type GuildNotify } from './hooks/useGuildActions';
import { useForge } from './hooks/useForge';
import { GuildHall, type HallSelection } from './hall/GuildHall';
import type { HallArea } from './hall/hallModel';
import { StatusCards } from './components/StatusCards';
import { KnightPanel } from './components/KnightPanel';
import { VisitorPanel } from './components/VisitorPanel';
import { GuildOverview, type OverviewSection } from './components/GuildOverview';
import { CouncilModal } from './components/CouncilModal';
import { KnightForgeModal } from './components/KnightForgeModal';

/** `/agents` (alias `/knights`): the guild hall where knights take quests and visitors drop in. */
export function KnightsPage(): React.ReactElement {
  const [banner, setBanner] = useState<{ text: string; error: boolean; at: number } | null>(null);
  const notify = useCallback<GuildNotify>((text, error = false) => setBanner({ text, error, at: Date.now() }), []);
  useEffect(() => {
    if (!banner || banner.error) return undefined;
    const id = window.setTimeout(() => setBanner((b) => (b && b.at === banner.at ? null : b)), 6000);
    return () => window.clearTimeout(id);
  }, [banner]);
  return (
    <GuildNotifyContext.Provider value={notify}>
      <GuildScreen banner={banner} onDismissBanner={() => setBanner(null)} />
    </GuildNotifyContext.Provider>
  );
}

function GuildScreen({ banner, onDismissBanner }: { banner: { text: string; error: boolean } | null; onDismissBanner: () => void }) {
  const { isMasked } = usePrivacyMask();
  const visible = usePageVisible();
  const { state, loaded, error, fetchedAt, approvals, activity } = useGuildData();
  const [selection, setSelectionState] = useState<HallSelection | null>(null);
  // When the selection last changed: a knight selected right after it was forged is not in the
  // hall snapshot until the next refetch, so only a newer snapshot may drop it.
  const selectedAtRef = useRef(0);
  const setSelection = useCallback((next: React.SetStateAction<HallSelection | null>) => {
    selectedAtRef.current = Date.now();
    setSelectionState(next);
  }, []);
  const [focus, setFocus] = useState<OverviewSection | null>(null);
  const [councilOpen, setCouncilOpen] = useState(false);
  const [council, setCouncil] = useState<Council | null>(null);
  const forge = useForge((id) => setSelection({ kind: 'knight', id }));

  const ticking = state.knights.some((k) => k.state === 'working' || k.state === 'waiting');
  const now = useNow(1000, ticking && visible);

  const selectedKnight = selection?.kind === 'knight' ? (state.knights.find((k) => k.id === selection.id) ?? null) : null;
  const selectedVisitor = selection?.kind === 'visitor' ? (state.visitors.find((v) => v.session_id === selection.id) ?? null) : null;

  // Drop a selection whose character left (judged by a snapshot taken after it was selected).
  useEffect(() => {
    if (!loaded || !selection || fetchedAt < selectedAtRef.current) return;
    if (selection.kind === 'knight' && !selectedKnight) setSelection(null);
    if (selection.kind === 'visitor' && !selectedVisitor) setSelection(null);
  }, [loaded, selection, selectedKnight, selectedVisitor, fetchedAt, setSelection]);

  const councilIds = useMemo(
    () => (council && council.status !== 'approved' && council.status !== 'failed' ? council.agent_ids : []),
    [council],
  );
  const forgeKnightId = forge.forge.open && forge.forge.mode === 'edit' ? forge.forge.knightId : null;
  const forgeKnight = forgeKnightId ? (state.knights.find((k) => k.id === forgeKnightId) ?? null) : null;
  const forgeCurrentLook = useMemo(() => (forgeKnight ? knightLook(forgeKnight) : null), [forgeKnight]);
  const shrineCount = state.knights.filter((k) => k.current_run?.pending_approval).length + approvals.length;

  const knightApprovals = useMemo(() => {
    if (!selectedKnight) return [];
    const runId = selectedKnight.current_run?.id;
    return approvals.filter(
      (a) => (runId && a.agent_run_id === runId) || (!a.agent_run_id && a.session_key && a.session_key.includes(selectedKnight.slug)),
    );
  }, [approvals, selectedKnight]);

  const onAreaClick = (area: HallArea) => {
    if (area === 'council') {
      setCouncilOpen(true);
      return;
    }
    if (area === 'forge') {
      forge.openCreate();
      return;
    }
    if (area === 'war_table') {
      const k = state.knights.find((x) => x.state === 'working');
      if (k) {
        setSelection({ kind: 'knight', id: k.id });
        return;
      }
    }
    if (area === 'infirmary') {
      const k = state.knights.find((x) => x.state === 'failed');
      if (k) {
        setSelection({ kind: 'knight', id: k.id });
        return;
      }
    }
    setSelection(null);
    setFocus(area === 'quest_board' ? 'quests' : area === 'shrine' ? 'shrine' : area === 'tavern' ? 'visitors' : null);
  };

  const onRecruitDraft = (draft: KnightDraft) => forge.openCreate(draft);

  return (
    <div className="guild-page" data-testid="knights-page" data-fui="knights-page">
      <header className="guild-header">
        <div className="guild-header__title">
          <span className="guild-header__code">M05 // THE GUILD</span>
          <h1>GUILD HALL</h1>
        </div>
        <div className="guild-header__meta">
          <span className={`guild-chip ${state.gateway_online ? 'guild-chip--ok' : 'guild-chip--bad'}`} data-testid="guild-gateway-chip">
            GATEWAY {state.gateway_online ? 'ONLINE' : 'OFFLINE'}
          </span>
          <span className="guild-chip" data-testid="guild-capacity-chip">
            RUNS {state.capacity.active}
            {state.capacity.max ? `/${state.capacity.max}` : ''}
          </span>
          <span className="guild-chip">KNIGHTS {state.knights.length}</span>
          <span className="guild-chip">VISITORS {state.visitors.length}</span>
        </div>
        <div className="guild-actions">
          <button
            type="button"
            className="guild-btn"
            data-testid="guild-quest-board-btn"
            onClick={() => {
              setSelection(null);
              setFocus('quests');
            }}
          >
            [QUEST BOARD {state.queue.length}]
          </button>
          <button
            type="button"
            className={`guild-btn${shrineCount > 0 ? ' guild-btn--primary' : ''}`}
            data-testid="guild-shrine-btn"
            onClick={() => {
              setSelection(null);
              setFocus('shrine');
            }}
          >
            [SHRINE {shrineCount}]
          </button>
          <button type="button" className="guild-btn guild-btn--cyan" data-testid="guild-council-btn" onClick={() => setCouncilOpen(true)}>
            {council ? '[⚑ COUNCIL IN SESSION]' : '[⚑ COUNCIL]'}
          </button>
          <button type="button" className="guild-btn guild-btn--primary" data-testid="forge-knight-btn" onClick={() => forge.openCreate()}>
            [+ FORGE KNIGHT]
          </button>
        </div>
      </header>

      {error && (
        <div className="guild-banner guild-banner--error" data-testid="guild-state-error">
          <span>The guild hall could not load: {error.message}</span>
        </div>
      )}
      {banner && (
        <div className={`guild-banner${banner.error ? ' guild-banner--error' : ''}`} data-testid="knights-status-banner" role="status">
          <span>{banner.text}</span>
          <button type="button" className="guild-btn guild-btn--small guild-btn--ghost" onClick={onDismissBanner}>
            [DISMISS]
          </button>
        </div>
      )}

      <StatusCards
        knights={state.knights}
        selectedId={selectedKnight?.id ?? null}
        onSelect={(id) => setSelection((cur) => (cur?.kind === 'knight' && cur.id === id ? null : { kind: 'knight', id }))}
        fetchedAt={fetchedAt}
        now={now}
      />

      <div className="guild-main">
        <GuildHall
          knights={state.knights}
          visitors={state.visitors}
          queue={state.queue}
          activity={activity}
          loaded={loaded}
          selected={selection}
          onSelect={(sel) => {
            setSelection(sel);
            if (!sel) setFocus(null);
          }}
          onAreaClick={onAreaClick}
          councilIds={councilIds}
          forgeKnightId={forgeKnightId}
          masked={isMasked}
        />
        {selectedKnight ? (
          <KnightPanel
            key={selectedKnight.id}
            knight={selectedKnight}
            queue={state.queue}
            approvals={knightApprovals}
            activity={activity[selectedKnight.id]}
            fetchedAt={fetchedAt}
            now={now}
            onClose={() => setSelection(null)}
            onEdit={() => forge.openEdit(selectedKnight.id)}
          />
        ) : selectedVisitor ? (
          <VisitorPanel key={selectedVisitor.session_id} visitor={selectedVisitor} knights={state.knights} onClose={() => setSelection(null)} onRecruitDraft={onRecruitDraft} />
        ) : (
          <GuildOverview
            state={state}
            approvals={approvals}
            focus={focus}
            onSelectKnight={(id) => setSelection({ kind: 'knight', id })}
            onSelectVisitor={(id) => setSelection({ kind: 'visitor', id })}
          />
        )}
      </div>

      <CouncilModal open={councilOpen} knights={state.knights} council={council} onCouncilChange={setCouncil} onClose={() => setCouncilOpen(false)} />

      <KnightForgeModal
        isOpen={forge.forge.open && (forge.forge.mode === 'create' || Boolean(forge.agent))}
        mode={forge.forge.mode}
        knight={forge.forge.mode === 'edit' ? forge.agent : null}
        draft={forge.forge.draft}
        triggers={forge.triggers}
        guildPolicy={state.policy}
        currentLook={forgeCurrentLook}
        onClose={forge.close}
        onSubmit={forge.submit}
        onDelete={async (id) => {
          await forge.remove(id);
          setSelection(null);
        }}
        onAddTrigger={forge.addTrigger}
        onDeleteTrigger={forge.removeTrigger}
        onPromote={forge.promote}
        onDemote={forge.demote}
        isSubmitting={forge.submitting}
      />
    </div>
  );
}
