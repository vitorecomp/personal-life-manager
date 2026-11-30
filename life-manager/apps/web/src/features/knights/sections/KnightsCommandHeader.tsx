import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import type { ComputedKnightTelemetry } from '../knightsModel';

export interface KnightsCommandHeaderProps {
  activeCount: number;
  barracksCount: number;
  selectedKnight: ComputedKnightTelemetry | null;
  setForgeMode: (mode: 'create' | 'edit') => void;
  setForgeOpen: (open: boolean) => void;
}

/** Top command header: unit counters plus the Configure / Forge Knight entry points. */
export function KnightsCommandHeader({
  activeCount,
  barracksCount,
  selectedKnight,
  setForgeMode,
  setForgeOpen,
}: KnightsCommandHeaderProps): React.ReactElement {
  return (
    <header
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px',
        padding: '10px 14px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              color: FUI_TOKENS.accentOrange,
            }}
          >
            M05 // AGENT STUDIO
          </span>
          <span
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              color: FUI_TOKENS.accentCyan,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              padding: '1px 6px',
              borderRadius: '0px',
            }}
          >
            ACTIVE UNITS: {activeCount} · BARRACKS: {barracksCount}
          </span>
        </div>
        <h1
          style={{
            margin: 0,
            fontFamily: FUI_TOKENS.fontSans,
            fontSize: '20px',
            fontWeight: 700,
            color: FUI_TOKENS.inkStark,
            letterSpacing: '0.02em',
          }}
        >
          ISOMETRIC KNIGHT ARENA // ORDER OF HERMES
        </h1>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        {selectedKnight && (
          <button
            type="button"
            data-testid="header-edit-knight-btn"
            onClick={() => {
              setForgeMode('edit');
              setForgeOpen(true);
            }}
            style={{
              padding: '8px 12px',
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              color: FUI_TOKENS.inkStark,
              backgroundColor: FUI_TOKENS.bgCarbon,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              borderRadius: '0px',
              cursor: 'pointer',
            }}
          >
            [✎ CONFIGURE {selectedKnight.name.toUpperCase()}]
          </button>
        )}

        <button
          type="button"
          data-testid="forge-knight-btn"
          onClick={() => {
            setForgeMode('create');
            setForgeOpen(true);
          }}
          style={{
            padding: '8px 14px',
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            fontWeight: 700,
            color: FUI_TOKENS.bgCarbon,
            backgroundColor: FUI_TOKENS.accentOrange,
            border: `1px solid ${FUI_TOKENS.accentOrange}`,
            borderRadius: '0px',
            cursor: 'pointer',
          }}
        >
          [+ FORGE KNIGHT]
        </button>
      </div>
    </header>
  );
}
