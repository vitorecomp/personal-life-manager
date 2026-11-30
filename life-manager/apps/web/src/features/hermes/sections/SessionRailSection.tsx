import React from 'react';
import { SessionRail } from '../components/SessionRail';
import type { HermesActions } from '../hooks/useHermesActions';
import type { HermesData } from '../hooks/useHermesData';

export interface SessionRailSectionProps {
  data: HermesData;
  actions: HermesActions;
}

/** Left region: session search / groups, profile + model selectors and session CRUD. */
export function SessionRailSection({ data, actions }: SessionRailSectionProps): React.ReactElement {
  const {
    sessions,
    activeSessionKey,
    searchQuery,
    setSearchQuery,
    showArchived,
    setShowArchived,
    selectedProfileSlug,
    setSelectedProfileSlug,
    selectedModel,
    setSelectedModel,
    agents,
    selectSession,
    handleCreateNewSession,
  } = data;
  const {
    handleRenameSession,
    handleTogglePinSession,
    handleToggleArchiveSession,
    handleForkSession,
    handleDeleteSession,
  } = actions;

  return (
    <SessionRail
      sessions={sessions}
      activeSessionKey={activeSessionKey}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      showArchived={showArchived}
      onToggleShowArchived={() => setShowArchived((v) => !v)}
      selectedProfileSlug={selectedProfileSlug}
      onSelectProfileSlug={setSelectedProfileSlug}
      selectedModel={selectedModel}
      onSelectModel={setSelectedModel}
      agents={agents}
      onSelectSession={selectSession}
      onCreateNewSession={() => void handleCreateNewSession()}
      onRenameSession={handleRenameSession}
      onTogglePinSession={handleTogglePinSession}
      onToggleArchiveSession={handleToggleArchiveSession}
      onForkSession={(key) => handleForkSession(key)}
      onDeleteSession={handleDeleteSession}
    />
  );
}
