/** Inline style constants shared by the Stock Cycle view's sections. */
import type React from 'react';
import { FUI_TOKENS } from '@hermes/ui';

export const CONTROL_BUTTON_STYLE: React.CSSProperties = {
  padding: '6px 10px',
  minHeight: '30px',
  backgroundColor: FUI_TOKENS.bgCarbon,
  color: FUI_TOKENS.inkStark,
  border: `1px solid ${FUI_TOKENS.borderHairline}`,
  fontFamily: FUI_TOKENS.fontMono,
  fontSize: '12px',
  fontWeight: 600,
  cursor: 'pointer',
  borderRadius: '0px',
  boxSizing: 'border-box',
};

export const ACTIVE_CONTROL_BUTTON_STYLE: React.CSSProperties = {
  ...CONTROL_BUTTON_STYLE,
  backgroundColor: FUI_TOKENS.accentOrange,
  color: FUI_TOKENS.bgCarbon,
  border: `1px solid ${FUI_TOKENS.accentOrange}`,
  fontWeight: 700,
};
