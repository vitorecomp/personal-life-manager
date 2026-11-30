import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { TurnOrderBar } from './components/TurnOrderBar';
import { KnightForgeModal } from './components/KnightForgeModal';
import { useKnightsData } from './hooks/useKnightsData';
import { ArenaTacticalSplit } from './sections/ArenaTacticalSplit';
import { KnightsCommandHeader } from './sections/KnightsCommandHeader';
import { KnightsStatusBanner } from './sections/KnightsStatusBanner';

export function KnightsPage(): React.ReactElement {
  const knightsData = useKnightsData();
  const {
    knights,
    queueQuery,
    allRuns,
    selectedKnight,
    castingKnightId,
    setSelectedKnightId,
    setSelectedRunId,
    statusMessage,
    setStatusMessage,
    activeCount,
    barracksCount,
    forgeOpen,
    setForgeOpen,
    forgeMode,
    setForgeMode,
    triggersQuery,
    handleForgeSubmit,
    handleDeleteKnight,
    handleAddTrigger,
    handleDeleteTrigger,
    isSubmittingForge,
  } = knightsData;

  return (
    <div
      data-testid="knights-page"
      data-fui="knights-page"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '14px 16px',
        backgroundColor: FUI_TOKENS.bgArena,
        color: FUI_TOKENS.inkStark,
        minHeight: '100%',
        borderRadius: '0px',
      }}
    >
      {/* Top Command Header */}
      <KnightsCommandHeader
        activeCount={activeCount}
        barracksCount={barracksCount}
        selectedKnight={selectedKnight}
        setForgeMode={setForgeMode}
        setForgeOpen={setForgeOpen}
      />

      {/* Status Notification Strip */}
      {statusMessage && (
        <KnightsStatusBanner statusMessage={statusMessage} setStatusMessage={setStatusMessage} />
      )}

      {/* Top Horizontal Turn-Order Queue */}
      <TurnOrderBar
        knights={knights}
        queueItems={queueQuery.data ?? []}
        recentRuns={allRuns}
        selectedKnightId={selectedKnight?.id ?? null}
        castingKnightId={castingKnightId}
        onSelectKnight={(knightId) => setSelectedKnightId(knightId)}
        onSelectRun={(runId) => setSelectedRunId(runId)}
      />

      {/* Main Tactical Split: Isometric Arena Board (Left/Center) + Battle Logs & Sandbox (Right) */}
      <ArenaTacticalSplit data={knightsData} />

      {/* Knight Forge Modal (Create / Edit / Delete / Triggers) */}
      <KnightForgeModal
        isOpen={forgeOpen}
        mode={forgeMode}
        initialKnight={forgeMode === 'edit' ? selectedKnight : null}
        triggers={triggersQuery.data ?? []}
        onClose={() => setForgeOpen(false)}
        onSubmit={handleForgeSubmit}
        onDelete={handleDeleteKnight}
        onAddTrigger={handleAddTrigger}
        onDeleteTrigger={handleDeleteTrigger}
        isSubmitting={isSubmittingForge}
      />
    </div>
  );
}
