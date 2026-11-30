import React from 'react';
import { FUI_TOKENS } from '@hermes/ui';

export interface KnightsStatusBannerProps {
  statusMessage: string;
  setStatusMessage: (message: string | null) => void;
}

/** Telemetry strip echoing the last arena action, with a dismiss button. */
export function KnightsStatusBanner({
  statusMessage,
  setStatusMessage,
}: KnightsStatusBannerProps): React.ReactElement {
  return (
    <div
      data-testid="knights-status-banner"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '6px 12px',
        backgroundColor: 'rgba(44, 229, 242, 0.12)',
        border: `1px solid ${FUI_TOKENS.accentCyan}`,
        borderRadius: '0px',
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        color: FUI_TOKENS.accentCyan,
      }}
    >
      <span>TELEMETRY // {statusMessage}</span>
      <button
        type="button"
        onClick={() => setStatusMessage(null)}
        style={{
          padding: '1px 6px',
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
          color: FUI_TOKENS.inkMuted,
          backgroundColor: 'transparent',
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          borderRadius: '0px',
          cursor: 'pointer',
        }}
      >
        [DISMISS]
      </button>
    </div>
  );
}
