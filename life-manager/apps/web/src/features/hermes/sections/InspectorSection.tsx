import React from 'react';
import { InspectorDrawer } from '../components/InspectorDrawer';
import type { HermesActions } from '../hooks/useHermesActions';
import type { HermesData } from '../hooks/useHermesData';

export interface InspectorSectionProps {
  data: HermesData;
  actions: HermesActions;
}

/** Right region: collapsible Vault source + /mcp tool inspector with Distill to Vault. */
export function InspectorSection({ data, actions }: InspectorSectionProps): React.ReactElement {
  const {
    activeSessionKey,
    vaultQuery,
    setVaultQuery,
    selectedNotePath,
    setSelectedNotePath,
    distillPending,
    distillError,
    lastDistilled,
    vaultNotes,
    selectedNote,
    noteLoading,
    noteError,
    turn,
    activeSessionSummary,
    messages,
    mergedUndoEntries,
    mergedApprovals,
  } = data;
  const { handleDistillToVault } = actions;

  return (
    <InspectorDrawer
      sessionKey={activeSessionKey}
      sessionTitle={activeSessionSummary?.title ?? activeSessionKey}
      messages={messages}
      liveToolCalls={turn?.toolCalls ?? []}
      approvals={mergedApprovals}
      undoEntries={mergedUndoEntries}
      vaultQuery={vaultQuery}
      onVaultQueryChange={setVaultQuery}
      vaultNotes={vaultNotes}
      selectedNotePath={selectedNotePath}
      onSelectNotePath={setSelectedNotePath}
      selectedNote={selectedNote}
      noteLoading={noteLoading}
      noteError={noteError}
      distillPending={distillPending}
      distillError={distillError}
      lastDistilled={lastDistilled}
      onDistillToVault={handleDistillToVault}
    />
  );
}
