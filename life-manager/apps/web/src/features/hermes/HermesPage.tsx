import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { useHermesActions } from './hooks/useHermesActions';
import { useHermesData } from './hooks/useHermesData';
import { ChatWorkspaceSection } from './sections/ChatWorkspaceSection';
import { InspectorSection } from './sections/InspectorSection';
import { SessionRailSection } from './sections/SessionRailSection';

export function HermesPage(): React.ReactElement {
  const data = useHermesData();
  const actions = useHermesActions(data);
  const { inspectorOpen } = data;

  return (
    <div
      data-testid="hermes-page"
      style={{
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        borderRadius: '0px',
      }}
      className={`flex-1 min-h-0 h-[calc(100vh-56px)] overflow-hidden p-3 grid gap-3 grid-cols-1 grid-rows-[minmax(0,1fr)] ${
        inspectorOpen
          ? 'xl:grid-cols-[280px_minmax(0,1fr)_320px] lg:grid-cols-[260px_minmax(0,1fr)]'
          : 'lg:grid-cols-[280px_minmax(0,1fr)]'
      }`}
    >
      {/* Left Region: Session Rail */}
      <SessionRailSection data={data} actions={actions} />

      {/* Center Region: Main Hermes Chat & Thinking Orb Workspace */}
      <ChatWorkspaceSection data={data} actions={actions} />

      {/* Right Region: Collapsible Source & Tool Inspector Drawer */}
      {inspectorOpen && <InspectorSection data={data} actions={actions} />}
    </div>
  );
}
