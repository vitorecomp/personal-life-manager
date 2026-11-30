import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import type { RoutinesData, RoutinesWorkspaceTab } from '../hooks/useRoutinesData';

export type RoutinesWorkspaceTabsProps = {
  tabs: ReadonlyArray<{ id: RoutinesWorkspaceTab; label: string; code: string }>;
} & Pick<RoutinesData, 'activeTab' | 'setActiveTab'>;

/** Sub-view navigation: stacks, ideal week, daily pulse, weekly review. */
export function RoutinesWorkspaceTabs({ tabs, activeTab, setActiveTab }: RoutinesWorkspaceTabsProps) {
  return (
    <div
      role="tablist"
      aria-label="Routines Workspace Views"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '6px',
        paddingTop: '8px',
        borderTop: `1px solid ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      {tabs.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setActiveTab(tab.id)}
            data-testid={`routines-subtab-${tab.id}`}
            style={{
              minHeight: '32px',
              padding: '6px 12px',
              backgroundColor: active ? FUI_TOKENS.inkStark : FUI_TOKENS.bgPanel,
              color: active ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
              border: `1px solid ${
                active ? FUI_TOKENS.inkStark : FUI_TOKENS.borderHairline
              }`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              borderRadius: '0px',
            }}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
