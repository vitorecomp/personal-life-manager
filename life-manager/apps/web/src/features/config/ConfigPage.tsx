import React, { useState } from 'react';
import { FUI_TOKENS, FuiPanelHeader, FuiTabs } from '@hermes/ui';
import { GameAssetsPanel } from './game/GameAssetsPanel';
import { UplinkAuthPanel } from './UplinkAuthPanel';

export type ConfigTab = 'game' | 'uplink';

const TABS: ReadonlyArray<{ id: ConfigTab; label: string; code: string }> = [
  { id: 'game', label: 'GAME', code: '12A' },
  { id: 'uplink', label: 'UPLINK', code: '12B' },
];

export interface ConfigPageProps {
  initialTab?: ConfigTab;
}

/** `/config` [12]: system settings. GAME (top-bar game monsters) and UPLINK (auth, PATs, pairing QR). */
export function ConfigPage({ initialTab = 'game' }: ConfigPageProps) {
  const [tab, setTab] = useState<ConfigTab>(initialTab);

  return (
    <div
      data-testid="config-page"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        fontFamily: FUI_TOKENS.fontMono,
        minWidth: 0,
        borderRadius: '0px',
      }}
    >
      <div
        style={{
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderRadius: '0px',
        }}
      >
        <FuiPanelHeader title="CONFIG // SYSTEM SETTINGS" code="12" accent="orange" />
        <FuiTabs<ConfigTab>
          tabs={TABS.map((t) => ({ id: t.id, label: t.label, code: t.code }))}
          activeTab={tab}
          onTabChange={setTab}
          ariaLabel="Config sections"
          variant="underline"
        />
        <div
          role="tabpanel"
          aria-label={tab === 'game' ? 'GAME settings' : 'UPLINK settings'}
          data-testid={`config-panel-${tab}`}
          style={{ padding: tab === 'game' ? '16px' : '0px', borderRadius: '0px' }}
        >
          {tab === 'game' ? <GameAssetsPanel /> : <UplinkAuthPanel />}
        </div>
      </div>
    </div>
  );
}
