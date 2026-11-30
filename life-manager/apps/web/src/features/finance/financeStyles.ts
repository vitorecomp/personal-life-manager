import type React from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { formatBrlCents, formatUsdCents } from '../../shared/format';
import type { AssetCurrency } from './api';

/** Inline style constants and display helpers shared by the Finance page sections. */

export function formatNativeAssetCurrency(cents: unknown, currency: AssetCurrency = 'BRL'): string {
  return currency === 'USD' ? formatUsdCents(cents) : formatBrlCents(cents);
}

export const INPUT_STYLE: React.CSSProperties = {
  padding: '6px 8px',
  minHeight: '32px',
  backgroundColor: FUI_TOKENS.bgCarbon,
  color: FUI_TOKENS.inkStark,
  border: `1px solid ${FUI_TOKENS.borderHairline}`,
  fontFamily: FUI_TOKENS.fontMono,
  fontSize: '12px',
  fontVariantNumeric: 'tabular-nums',
  borderRadius: '0px',
  boxSizing: 'border-box',
};

export const BUTTON_STYLE: React.CSSProperties = {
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
};

export const PRIMARY_BUTTON_STYLE: React.CSSProperties = {
  ...BUTTON_STYLE,
  backgroundColor: FUI_TOKENS.accentOrange,
  color: FUI_TOKENS.bgCarbon,
  border: `1px solid ${FUI_TOKENS.accentOrange}`,
};
