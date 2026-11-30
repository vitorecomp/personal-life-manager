import React from 'react';
import { SessionRail } from '../components/SessionRail';
import type { HermesActions } from '../hooks/useHermesActions';
import { ACTIVE_WINDOW_MINUTES, type HermesData } from '../hooks/useHermesData';

export interface SessionRailSectionProps {
  data: HermesData;
  actions: HermesActions;
}

/** Left region: gateway sessions (source / active / archived filters), legacy archive, CRUD. */
export function SessionRailSection({ data, actions }: SessionRailSectionProps): React.ReactElement {
  return (
    <SessionRail
      sessions={data.gatewaySessions}
      legacySessions={data.legacySessions}
      selection={data.selection}
      masked={data.isMasked}
      searchQuery={data.searchQuery}
      onSearchQueryChange={data.setSearchQuery}
      sources={data.sources}
      sourceFilter={data.sourceFilter}
      onSourceFilterChange={data.setSourceFilter}
      activeOnly={data.activeOnly}
      activeWindowMinutes={ACTIVE_WINDOW_MINUTES}
      onToggleActiveOnly={() => data.setActiveOnly((v) => !v)}
      showArchived={data.showArchived}
      onToggleShowArchived={() => data.setShowArchived((v) => !v)}
      legacyOpen={data.legacyOpen}
      onToggleLegacyOpen={() => data.setLegacyOpen((v) => !v)}
      loading={data.gatewayListLoading}
      listError={data.gatewayListError}
      railError={data.railError}
      creating={data.creating}
      hasMore={data.hasMoreSessions}
      loadingMore={data.loadingMoreSessions}
      onLoadMore={data.loadMoreSessions}
      onSelectSession={(id) => data.select({ kind: 'gateway', id })}
      onSelectLegacy={(key) => data.select({ kind: 'legacy', id: key })}
      onCreateNewSession={() => void data.handleCreateNewSession()}
      onRenameSession={actions.handleRenameSession}
      onSetFolder={actions.handleSetFolder}
      onTogglePinSession={actions.handleTogglePinSession}
      onToggleArchiveSession={actions.handleToggleArchiveSession}
      onForkSession={actions.handleForkSession}
      onDeleteSession={actions.handleDeleteSession}
    />
  );
}
