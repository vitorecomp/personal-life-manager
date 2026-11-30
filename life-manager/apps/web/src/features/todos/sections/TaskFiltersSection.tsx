import React from 'react';
import { FuiButton, FuiTabs, FUI_TOKENS } from '@hermes/ui';
import type { ProjectArea, TaskEnergyLevel, TaskPriority } from '../api';
import type { TodosData } from '../hooks/useTodosData';

export interface TaskFiltersSectionProps {
  data: TodosData;
}

/** GTD smart perspectives, layout switcher, project/priority/energy filter strip and the new-project form. */
export function TaskFiltersSection({ data }: TaskFiltersSectionProps) {
  const {
    perspectiveTabs,
    perspective,
    setPerspective,
    layoutTabs,
    layoutMode,
    setLayoutMode,
    selectedProjectId,
    setSelectedProjectId,
    projects,
    showNewProjectForm,
    setShowNewProjectForm,
    priorityFilter,
    setPriorityFilter,
    energyFilter,
    setEnergyFilter,
    handleCreateNewProject,
    newProjectName,
    setNewProjectName,
    newProjectArea,
    setNewProjectArea,
  } = data;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        padding: '10px',
        borderRadius: '0px',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          borderRadius: '0px',
        }}
      >
        <FuiTabs
          ariaLabel="GTD Smart Perspectives"
          tabs={perspectiveTabs}
          activeTab={perspective}
          onTabChange={(next) => setPerspective(next)}
        />

        <FuiTabs
          ariaLabel="Tactical Layout Mode Switcher"
          variant="solid"
          tabs={layoutTabs}
          activeTab={layoutMode}
          onTabChange={(next) => setLayoutMode(next)}
        />
      </div>

      {/* Project & Attribute Filter Strip */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          paddingTop: '6px',
          borderTop: `1px solid ${FUI_TOKENS.borderHairline}`,
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
          borderRadius: '0px',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', borderRadius: '0px' }}>
          <span style={{ color: FUI_TOKENS.inkMuted }}>PROJECT SCOPE:</span>
          <FuiButton
            variant={selectedProjectId === 'all' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => setSelectedProjectId('all')}
          >
            ALL PROJECTS
          </FuiButton>
          {projects.map((p) => (
            <FuiButton
              key={p.id}
              data-testid={`project-filter-btn-${p.id}`}
              variant={selectedProjectId === p.id ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setSelectedProjectId(p.id)}
            >
              {p.name}
            </FuiButton>
          ))}
          <FuiButton
            data-testid="toggle-new-project-btn"
            variant="ghost"
            size="sm"
            onClick={() => setShowNewProjectForm((prev) => !prev)}
          >
            {showNewProjectForm ? '✕ CANCEL' : '+ NEW PROJECT'}
          </FuiButton>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', borderRadius: '0px' }}>
          <select
            data-testid="todos-priority-filter"
            aria-label="Filter by priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as TaskPriority | 'all')}
            style={{
              minHeight: '28px',
              padding: '4px 8px',
              backgroundColor: FUI_TOKENS.bgCarbon,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            <option value="all">PRIORITY: ALL</option>
            <option value="urgent">!URGENT</option>
            <option value="high">!HIGH</option>
            <option value="medium">!MEDIUM</option>
            <option value="low">!LOW</option>
          </select>

          <select
            data-testid="todos-energy-filter"
            aria-label="Filter by energy level"
            value={energyFilter}
            onChange={(e) => setEnergyFilter(e.target.value as TaskEnergyLevel | 'all')}
            style={{
              minHeight: '28px',
              padding: '4px 8px',
              backgroundColor: FUI_TOKENS.bgCarbon,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            <option value="all">ENERGY: ALL</option>
            <option value="deep">@DEEP</option>
            <option value="shallow">@SHALLOW</option>
            <option value="quick">@QUICK</option>
          </select>
        </div>
      </div>

      {showNewProjectForm && (
        <form
          data-testid="new-project-form"
          onSubmit={handleCreateNewProject}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            padding: '8px',
            backgroundColor: FUI_TOKENS.bgCarbon,
            border: `1px solid ${FUI_TOKENS.accentOrange}`,
            borderRadius: '0px',
          }}
        >
          <input
            type="text"
            data-testid="new-project-name-input"
            aria-label="New project name"
            placeholder="Project name (e.g. Raft Storage Engine)"
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            style={{
              flex: 1,
              minWidth: '180px',
              minHeight: '30px',
              padding: '4px 8px',
              backgroundColor: FUI_TOKENS.bgPanel,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              color: FUI_TOKENS.inkStark,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          />
          <select
            data-testid="new-project-area-select"
            aria-label="New project area"
            value={newProjectArea}
            onChange={(e) => setNewProjectArea(e.target.value as ProjectArea)}
            style={{
              minHeight: '30px',
              padding: '4px 8px',
              backgroundColor: FUI_TOKENS.bgPanel,
              color: FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            <option value="system">AREA: SYSTEM</option>
            <option value="work">AREA: WORK</option>
            <option value="learning">AREA: LEARNING</option>
            <option value="health">AREA: HEALTH</option>
            <option value="finance">AREA: FINANCE</option>
            <option value="personal">AREA: PERSONAL</option>
          </select>
          <FuiButton
            data-testid="create-project-submit-btn"
            type="submit"
            variant="primary"
            size="sm"
          >
            CREATE PROJECT
          </FuiButton>
        </form>
      )}
    </div>
  );
}
