import React, { useEffect } from 'react';
import { FuiButton, FuiPanelHeader, FUI_TOKENS } from '@hermes/ui';
import { UplinkAuthPanel } from '../../features/config';
import { useAppStore } from '../../shared/store/appStore';

/**
 * The header's [UPLINK // AUTH] modal: a dialog around the Config page's UPLINK panel. The panel
 * unmounts on close, which clears its one-time secrets (minted PAT, pairing QR, password).
 */
export function AuthSettingsModal() {
  const open = useAppStore((s) => s.authModalOpen);
  const setOpen = useAppStore((s) => s.setAuthModalOpen);

  // Dismiss on Escape.
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, setOpen]);

  if (!open) {
    return null;
  }

  return (
    <div
      data-testid="auth-settings-backdrop"
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 950,
        backgroundColor: 'rgba(8, 8, 11, 0.84)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
        borderRadius: '0px',
      }}
    >
      <div
        data-testid="auth-settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Operator Auth, PAT Manager & Mobile Pairing QR"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '720px',
          maxHeight: '90vh',
          overflowY: 'auto',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.accentOrange}`,
          color: FUI_TOKENS.inkStark,
          fontFamily: FUI_TOKENS.fontMono,
          borderRadius: '0px',
        }}
      >
        <FuiPanelHeader
          title="UPLINK // AUTH, PERSONAL ACCESS TOKENS & PAIRING QR"
          code="SEC_01"
          accent="orange"
          actions={
            <FuiButton variant="secondary" size="sm" onClick={() => setOpen(false)}>
              [ESC]
            </FuiButton>
          }
        />
        <UplinkAuthPanel />
      </div>
    </div>
  );
}
