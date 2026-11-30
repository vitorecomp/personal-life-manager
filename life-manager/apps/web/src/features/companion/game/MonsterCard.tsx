import React, { useEffect, useRef } from 'react';
import { FUI_TOKENS } from '@hermes/ui';

export const MONSTER_CARD_WIDTH = 232;
export const MONSTER_TOOLTIP_WIDTH = 220;

interface MonsterTooltipProps {
  id: string;
  left: number;
  top: number;
  title: string;
  timeLeft: string;
  overdue: boolean;
}

/** Hover / focus tooltip under a monster: task title and time left. */
export function MonsterTooltip({ id, left, top, title, timeLeft, overdue }: MonsterTooltipProps) {
  return (
    <div
      id={id}
      role="tooltip"
      data-testid="companion-monster-tooltip"
      style={{
        position: 'absolute',
        left: `${left}px`,
        top: `${top}px`,
        width: `${MONSTER_TOOLTIP_WIDTH}px`,
        padding: '6px 8px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${overdue ? FUI_TOKENS.accentVermilion : FUI_TOKENS.borderHairline}`,
        borderLeft: `3px solid ${overdue ? FUI_TOKENS.accentVermilion : FUI_TOKENS.accentOrange}`,
        color: FUI_TOKENS.inkStark,
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        lineHeight: 1.35,
        pointerEvents: 'none',
        zIndex: 60,
        boxSizing: 'border-box',
        borderRadius: '0px',
      }}
    >
      <div
        style={{
          fontWeight: 700,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {title}
      </div>
      <div style={{ color: overdue ? FUI_TOKENS.accentVermilion : FUI_TOKENS.inkMuted }}>
        {timeLeft}
        {overdue ? ' · OVERDUE' : ''}
      </div>
    </div>
  );
}

interface MonsterCardProps {
  left: number;
  top: number;
  title: string;
  timeLeft: string;
  overdue: boolean;
  engaged: boolean;
  engaging: boolean;
  error: string | null;
  onEngage: () => void;
  onOpen: () => void;
  onClose: () => void;
}

/** The square card a click on a monster opens: title, time left, [ENGAGE ▶] and [OPEN]. */
export function MonsterCard({
  left,
  top,
  title,
  timeLeft,
  overdue,
  engaged,
  engaging,
  error,
  onEngage,
  onOpen,
  onClose,
}: MonsterCardProps) {
  const engageRef = useRef<HTMLButtonElement | null>(null);
  const openRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    (engaged ? openRef.current : engageRef.current)?.focus();
    // Focus once when the card opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const buttonStyle = (primary: boolean, disabled = false): React.CSSProperties => ({
    flex: 1,
    padding: '6px 8px',
    fontFamily: FUI_TOKENS.fontMono,
    fontSize: '12px',
    fontWeight: 700,
    letterSpacing: '0.04em',
    color: primary ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
    backgroundColor: primary ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
    border: `1px solid ${primary ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.6 : 1,
    borderRadius: '0px',
  });

  return (
    <div
      role="dialog"
      aria-label={`Monster: ${title}`}
      data-testid="companion-monster-card"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      style={{
        position: 'absolute',
        left: `${left}px`,
        top: `${top}px`,
        width: `${MONSTER_CARD_WIDTH}px`,
        minHeight: '132px',
        padding: '10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.accentOrange}`,
        color: FUI_TOKENS.inkStark,
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        zIndex: 61,
        boxSizing: 'border-box',
        boxShadow: '0 6px 18px rgba(8, 8, 11, 0.7)',
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
        <div
          data-testid="companion-monster-card-title"
          style={{ fontWeight: 700, lineHeight: 1.35, wordBreak: 'break-word' }}
        >
          {title}
        </div>
        <button
          type="button"
          aria-label="Close monster card"
          data-testid="companion-monster-card-close"
          onClick={onClose}
          style={{
            padding: '0 6px',
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.inkMuted,
            backgroundColor: 'transparent',
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            cursor: 'pointer',
            borderRadius: '0px',
          }}
        >
          ×
        </button>
      </div>
      <div style={{ color: overdue ? FUI_TOKENS.accentVermilion : FUI_TOKENS.inkMuted }}>
        {timeLeft}
        {overdue ? ' · OVERDUE' : ''}
      </div>
      {error && (
        <div role="alert" style={{ color: FUI_TOKENS.accentVermilion }}>
          {error}
        </div>
      )}
      <div style={{ display: 'flex', gap: '6px', marginTop: 'auto' }}>
        <button
          ref={engageRef}
          type="button"
          data-testid="companion-monster-engage"
          disabled={engaged || engaging}
          onClick={onEngage}
          style={buttonStyle(true, engaged || engaging)}
        >
          {engaged ? 'ENGAGED' : engaging ? 'ENGAGING…' : 'ENGAGE ▶'}
        </button>
        <button
          ref={openRef}
          type="button"
          data-testid="companion-monster-open"
          onClick={onOpen}
          style={buttonStyle(false)}
        >
          OPEN
        </button>
      </div>
    </div>
  );
}
