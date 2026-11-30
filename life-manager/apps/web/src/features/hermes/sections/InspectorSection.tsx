import React from 'react';
import { InspectorDrawer } from '../components/InspectorDrawer';
import { turnToolCalls, MASKED_TITLE } from '../gatewayModel';
import type { HermesActions } from '../hooks/useHermesActions';
import type { HermesData } from '../hooks/useHermesData';

export interface InspectorSectionProps {
  data: HermesData;
  actions: HermesActions;
}

/** Right region: collapsible Vault source + tool inspector with Distill to Vault. */
export function InspectorSection({ data, actions }: InspectorSectionProps): React.ReactElement {
  const sessionRef = data.activeGatewayId ?? data.activeLegacyKey ?? 'NEW CHAT';
  const title = data.isMasked && data.activeTitle ? MASKED_TITLE : data.activeTitle || sessionRef;
  return (
    <InspectorDrawer
      sessionKey={sessionRef}
      sessionTitle={title}
      messages={data.inspectorMessages}
      liveToolCalls={turnToolCalls(data.turn)}
      approvals={data.mergedApprovals}
      undoEntries={data.mergedUndoEntries}
      vaultQuery={data.vaultQuery}
      onVaultQueryChange={data.setVaultQuery}
      vaultNotes={data.vaultNotes}
      selectedNotePath={data.selectedNotePath}
      onSelectNotePath={data.setSelectedNotePath}
      selectedNote={data.selectedNote}
      noteLoading={data.noteLoading}
      noteError={data.noteError}
      distillPending={data.distillPending}
      distillError={data.distillError}
      lastDistilled={data.lastDistilled}
      onDistillToVault={actions.handleDistillToVault}
    />
  );
}
