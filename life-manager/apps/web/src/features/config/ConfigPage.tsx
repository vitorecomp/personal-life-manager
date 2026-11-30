import React, { useState } from 'react';
import { FUI_TOKENS, FuiPanelHeader, FuiTabs } from '@hermes/ui';
import { GameAssetsPanel } from './game/GameAssetsPanel';
import { GalleryPanel } from './gallery/GalleryPanel';
import type { GalleryFilter } from './gallery/galleryModel';
import { GuildPolicyPanel } from './guild/GuildPolicyPanel';
import { UplinkAuthPanel } from './UplinkAuthPanel';

export type ConfigTab = 'game' | 'guild' | 'gallery' | 'uplink';

const TABS: ReadonlyArray<{ id: ConfigTab; label: string; code: string }> = [
  { id: 'game', label: 'GAME', code: '12A' },
  { id: 'guild', label: 'GUILD', code: '12B' },
  { id: 'gallery', label: 'GALLERY', code: '12C' },
  { id: 'uplink', label: 'UPLINK', code: '12D' },
];

export interface ConfigPageProps {
  /** Defaults to `?tab=` of the URL (`/config?tab=gallery&kind=visitor`), else GAME. */
  initialTab?: ConfigTab;
}

/** `?tab=gallery&kind=visitor&status=pending` → the tab and the gallery's opening filter. */
function fromLocation(): { tab: ConfigTab | null; gallery: Partial<GalleryFilter> } {
  if (typeof window === 'undefined') return { tab: null, gallery: {} };
  const q = new URLSearchParams(window.location.search);
  const tab = q.get('tab');
  const kind = q.get('kind');
  const status = q.get('status');
  const gallery: Partial<GalleryFilter> = {};
  if (kind === 'knight' || kind === 'visitor') gallery.kind = kind;
  if (status === 'pending' || status === 'approved' || status === 'rejected' || status === 'retired') gallery.status = status;
  return { tab: TABS.some((t) => t.id === tab) ? (tab as ConfigTab) : null, gallery };
}

/**
 * `/config` [12]: system settings. GAME (top-bar game monsters), GUILD (the guild policy for default
 * knights), GALLERY (knight and visitor characters: credits, generation, review) and UPLINK (auth,
 * PATs, pairing QR).
 */
export function ConfigPage({ initialTab }: ConfigPageProps) {
  const [initial] = useState(fromLocation);
  const [tab, setTab] = useState<ConfigTab>(initialTab ?? initial.tab ?? 'game');
  const [galleryFilter, setGalleryFilter] = useState<Partial<GalleryFilter>>(initial.gallery);
  // A new key remounts the gallery so a link's filter applies even when the tab was open before.
  const [galleryKey, setGalleryKey] = useState(0);

  const openGallery = (filter: Partial<GalleryFilter>) => {
    setGalleryFilter(filter);
    setGalleryKey((k) => k + 1);
    setTab('gallery');
  };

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
          aria-label={`${TABS.find((t) => t.id === tab)?.label ?? ''} settings`}
          data-testid={`config-panel-${tab}`}
          style={{ padding: tab === 'uplink' ? '0px' : '16px', borderRadius: '0px' }}
        >
          {tab === 'game' ? (
            <GameAssetsPanel />
          ) : tab === 'guild' ? (
            <GuildPolicyPanel onOpenGallery={openGallery} />
          ) : tab === 'gallery' ? (
            <GalleryPanel key={galleryKey} initialFilter={galleryFilter} />
          ) : (
            <UplinkAuthPanel />
          )}
        </div>
      </div>
    </div>
  );
}
