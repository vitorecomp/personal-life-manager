import React, { useMemo, useState } from 'react';
import {
  FUI_TOKENS,
  GAME_MONSTER_FALLBACKS,
  GAME_MONSTER_KEYS,
  gameAssetSprite,
  PixelSprite,
  type GameMonsterKey,
  type SpriteSheetDescriptor,
} from '@hermes/ui';
import type { GameAsset } from './api';
import type { MonsterSpriteChoice, WaveMonster } from './model';

export interface MonsterSpriteProps {
  descriptor: SpriteSheetDescriptor;
  sheetUrl: string;
  fallback: { descriptor: SpriteSheetDescriptor; sheetUrl: string };
}

/** Stable sprite props per bundled monster (PixelSprite restarts when these identities change). */
const BUNDLED_SPRITES: Readonly<Record<GameMonsterKey, MonsterSpriteProps>> = Object.fromEntries(
  GAME_MONSTER_KEYS.map((key) => {
    const fb = GAME_MONSTER_FALLBACKS[key];
    const fallback = { descriptor: fb.descriptor, sheetUrl: fb.sheetUrl };
    return [key, { descriptor: fb.descriptor, sheetUrl: fb.sheetUrl, fallback }];
  }),
) as Record<GameMonsterKey, MonsterSpriteProps>;

/** `<PixelSprite>` props for a monster choice, memoized on the asset's identity-defining fields. */
export function useMonsterSprite(choice: MonsterSpriteChoice): MonsterSpriteProps {
  const asset = choice.source === 'asset' ? choice.asset : null;
  const bundledKey = choice.source === 'fallback' ? choice.key : null;
  const animationsKey = asset ? JSON.stringify(asset.animations ?? null) : '';
  return useMemo(() => {
    if (asset) {
      const sprite = gameAssetSprite(asset);
      return { descriptor: sprite.descriptor, sheetUrl: sprite.sheetUrl, fallback: sprite.fallback };
    }
    return BUNDLED_SPRITES[bundledKey ?? 'slime'];
    // The asset object is new on every refetch; only these fields change the sprite.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset?.id, asset?.sheet_url, asset?.sheet_width, asset?.sheet_height, animationsKey, bundledKey]);
}

/** `<PixelSprite>` props for an API asset (memoized; see `useMonsterSprite`). */
export function useGameAssetSprite(asset: GameAsset): MonsterSpriteProps {
  return useMonsterSprite({ source: 'asset', asset });
}

/** Walk-in speed of entering monsters, CSS px per second. */
export const MONSTER_ENTER_SPEED = 260;

export function monsterEnterMs(distancePx: number): number {
  return Math.round(Math.max(700, (Math.max(0, distancePx) / MONSTER_ENTER_SPEED) * 1000));
}

/** Elite: a crisp 1-native-pixel amber outline with a soft glow. */
const ELITE_OUTLINE =
  'drop-shadow(2px 0 0 #F59E0B) drop-shadow(-2px 0 0 #F59E0B) drop-shadow(0 2px 0 #F59E0B) ' +
  'drop-shadow(0 -2px 0 #F59E0B) drop-shadow(0 0 3px rgba(245, 158, 11, 0.7))';

export function hpColor(monster: Pick<WaveMonster, 'hp' | 'maxHp' | 'enraged'>): string {
  if (monster.enraged) return FUI_TOKENS.accentVermilion;
  const pct = monster.maxHp > 0 ? monster.hp / monster.maxHp : 0;
  if (pct > 0.5) return FUI_TOKENS.accentPhosphor;
  if (pct > 0.2) return FUI_TOKENS.accentAmber;
  return FUI_TOKENS.accentVermilion;
}

interface MonsterUnitProps {
  monster: WaveMonster;
  choice: MonsterSpriteChoice;
  /** Centre of the 64 px frame, CSS px from the lane's left edge. */
  centerX: number;
  bottomPx: number;
  scale: number;
  /** Distance to walk in from (off the right edge), CSS px; 0 = no entrance. */
  enterFromPx: number;
  animation: 'idle' | 'hurt';
  /** Bolts that hit it so far (exposed for tests). */
  hitNonce: number;
  /** Just hit: flash for a moment. */
  hurt: boolean;
  paused: boolean;
  motion: boolean;
  ariaLabel: string;
  tooltipId?: string;
  selected: boolean;
  onHover: (taskId: string | null) => void;
  onActivate: (taskId: string) => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}

/** A task as a monster: a focusable button with its sprite, health bar and state effects. */
export const MonsterUnit = React.memo(function MonsterUnit({
  monster,
  choice,
  centerX,
  bottomPx,
  scale,
  enterFromPx,
  animation,
  hitNonce,
  hurt,
  paused,
  motion,
  ariaLabel,
  tooltipId,
  selected,
  onHover,
  onActivate,
  buttonRef,
}: MonsterUnitProps) {
  const sprite = useMonsterSprite(choice);
  const frame = 32 * scale;
  const taskId = monster.task.id;
  const hpPct = monster.maxHp > 0 ? Math.max(0, Math.min(1, monster.hp / monster.maxHp)) : 0;
  const stateClass = monster.enraged
    ? 'hermes-game-enraged'
    : monster.overdue
      ? 'hermes-game-overdue'
      : undefined;
  // The walk-in is decided once, at mount: later slot shifts glide via `left` instead.
  const [enterDx] = useState(() => (motion ? Math.max(0, Math.round(enterFromPx)) : 0));
  const entering = enterDx > 0;

  return (
    <button
      ref={buttonRef}
      type="button"
      className="hermes-game-monster"
      data-testid={`companion-monster-${taskId}`}
      data-monster-tier={monster.tier}
      data-monster-energy={monster.energy ?? 'none'}
      data-monster-source={choice.source === 'asset' ? `asset:${choice.asset.id}` : `bundled:${choice.key}`}
      data-overdue={monster.overdue ? 'true' : 'false'}
      data-enraged={monster.enraged ? 'true' : 'false'}
      data-target={monster.isTarget ? 'true' : 'false'}
      data-hp={monster.hp}
      data-hits={hitNonce}
      data-max-hp={monster.maxHp}
      aria-label={ariaLabel}
      aria-describedby={tooltipId}
      aria-expanded={selected}
      onMouseEnter={() => onHover(taskId)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(taskId)}
      onBlur={() => onHover(null)}
      onClick={() => onActivate(taskId)}
      style={{
        position: 'absolute',
        left: `${Math.round(centerX - frame / 2)}px`,
        bottom: `${bottomPx}px`,
        width: `${frame}px`,
        height: `${frame}px`,
        padding: 0,
        margin: 0,
        border: 'none',
        background: 'transparent',
        cursor: 'pointer',
        lineHeight: 0,
        transition: motion ? 'left 700ms ease-out' : undefined,
        animation: entering
          ? `hermes-game-enter ${monsterEnterMs(enterDx)}ms linear both`
          : undefined,
        ['--hermes-enter-dx' as string]: `${enterDx}px`,
        borderRadius: '0px',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: `${Math.round(frame / 2 - 18)}px`,
          top: '2px',
          width: '36px',
          height: '4px',
          backgroundColor: FUI_TOKENS.bgCarbon,
          border: `1px solid ${monster.isTarget ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
          boxSizing: 'border-box',
          zIndex: 2,
          borderRadius: '0px',
        }}
      >
        <span
          data-testid={`companion-monster-hp-${taskId}`}
          style={{
            display: 'block',
            height: '100%',
            width: `${Math.max(monster.enraged ? 6 : 0, Math.round(hpPct * 100))}%`,
            backgroundColor: hpColor(monster),
            borderRadius: '0px',
          }}
        />
      </span>
      <span
        aria-hidden="true"
        style={{
          display: 'block',
          filter: monster.tier === 'elite' ? ELITE_OUTLINE : undefined,
          borderRadius: '0px',
        }}
      >
        <span className={stateClass} style={{ display: 'block', borderRadius: '0px' }}>
          <span
            className={hurt && motion ? 'hermes-game-hit' : undefined}
            style={{ display: 'block', borderRadius: '0px' }}
          >
            <PixelSprite
              descriptor={sprite.descriptor}
              sheetUrl={sprite.sheetUrl}
              fallback={sprite.fallback}
              animation={animation}
              scale={scale}
              paused={paused}
              alt={`${monster.tier} monster`}
            />
          </span>
        </span>
      </span>
    </button>
  );
});

interface DyingMonsterProps {
  choice: MonsterSpriteChoice;
  centerX: number;
  bottomPx: number;
  scale: number;
  paused: boolean;
  taskId: string;
}

/** A defeated monster playing `death` and fading out (not interactive). */
export function DyingMonster({ choice, centerX, bottomPx, scale, paused, taskId }: DyingMonsterProps) {
  const sprite = useMonsterSprite(choice);
  const frame = 32 * scale;
  return (
    <span
      aria-hidden="true"
      className="hermes-game-dying"
      data-testid={`companion-monster-dying-${taskId}`}
      style={{
        position: 'absolute',
        left: `${Math.round(centerX - frame / 2)}px`,
        bottom: `${bottomPx}px`,
        width: `${frame}px`,
        height: `${frame}px`,
        lineHeight: 0,
        pointerEvents: 'none',
        borderRadius: '0px',
      }}
    >
      <PixelSprite
        descriptor={sprite.descriptor}
        sheetUrl={sprite.sheetUrl}
        fallback={sprite.fallback}
        animation="death"
        scale={scale}
        paused={paused}
        alt="defeated monster"
      />
    </span>
  );
}
