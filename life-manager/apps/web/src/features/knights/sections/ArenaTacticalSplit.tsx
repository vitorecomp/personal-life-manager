import React from 'react';
import { IsometricArenaBoard } from '../components/IsometricArenaBoard';
import { SkillSlotHud } from '../components/SkillSlotHud';
import { BattleLogsPanel } from '../components/BattleLogsPanel';
import type { KnightsData } from '../hooks/useKnightsData';

export interface ArenaTacticalSplitProps {
  data: KnightsData;
}

/**
 * Main tactical split: the isometric arena board and skill-slot HUD on the left, battle logs and
 * the dispatch sandbox on the right.
 */
export function ArenaTacticalSplit({ data }: ArenaTacticalSplitProps): React.ReactElement {
  const {
    knights,
    selectedKnight,
    castingKnightId,
    redeployBusyId,
    setSelectedKnightId,
    handleDeployKnightToZone,
    setForgeMode,
    setForgeOpen,
    handleDispatchKnight,
    handleChangeSkillPolicy,
    isSavingPolicy,
    allRuns,
    selectedRun,
    setSelectedRunId,
    isDispatching,
  } = data;

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) 370px',
        gap: '12px',
        alignItems: 'start',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', minWidth: 0 }}>
        <IsometricArenaBoard
          knights={knights}
          selectedKnightId={selectedKnight?.id ?? null}
          activeTurnKnightId={selectedKnight?.id ?? null}
          castingKnightId={castingKnightId}
          redeployBusyId={redeployBusyId}
          onSelectKnight={(id) => setSelectedKnightId(id)}
          onRedeployKnight={handleDeployKnightToZone}
          onOpenForgeEdit={(knight) => {
            setSelectedKnightId(knight.id);
            setForgeMode('edit');
            setForgeOpen(true);
          }}
          onDispatchKnight={(knight, dryRun) => {
            setSelectedKnightId(knight.id);
            handleDispatchKnight(
              dryRun,
              `Execute ${knight.name} tactical sweep across assigned domains.`,
            );
          }}
        />

        <SkillSlotHud
          selectedKnight={selectedKnight}
          onChangeSkillPolicy={handleChangeSkillPolicy}
          onOpenForgeEdit={(knight) => {
            setSelectedKnightId(knight.id);
            setForgeMode('edit');
            setForgeOpen(true);
          }}
          onQuickDeployZone={(knight, zone) => handleDeployKnightToZone(knight, zone, 0, 0)}
          isSavingPolicy={isSavingPolicy}
        />
      </div>

      <BattleLogsPanel
        selectedKnight={selectedKnight}
        knights={knights}
        runs={allRuns}
        selectedRun={selectedRun}
        onSelectRun={(runId) => setSelectedRunId(runId)}
        onDispatchKnight={handleDispatchKnight}
        isDispatching={isDispatching}
      />
    </div>
  );
}
