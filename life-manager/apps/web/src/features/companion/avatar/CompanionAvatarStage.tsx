/**
 * The 420×360 stage at the top of the `Cmd+J` popup: the ink-splash backdrop, a square FUI frame and
 * the companion. With a mesh avatar configured (`meshAvatarSource.ts`) and WebGL2 available it plays
 * the smooth mesh avatar, loaded lazily on first open; otherwise, or when loading fails, it shows
 * the pixel portrait it is given (`companion-portrait-sprite`).
 */
import React, { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import backdropUrl from '@hermes/ui/frieren-mesh/frieren-backdrop.png?url';
import type { CompanionMood } from '../companionMood';

const MeshAvatarView = lazy(() => import('./MeshAvatarView'));

export const AVATAR_STAGE_HEIGHT_PX = 360;

const ORANGE = FUI_TOKENS.accentOrange;
const INK = FUI_TOKENS.inkStark;
const HAIRLINE = FUI_TOKENS.borderHairline;
const MONO = FUI_TOKENS.fontMono;

let webgl2Support: boolean | null = null;

/** Whether this browser can create a WebGL2 context (checked once). jsdom: no. */
export function supportsWebGL2(): boolean {
  if (webgl2Support !== null) return webgl2Support;
  webgl2Support = false;
  try {
    if (typeof document !== 'undefined' && typeof WebGL2RenderingContext !== 'undefined') {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (gl) {
        webgl2Support = true;
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
  } catch {
    webgl2Support = false;
  }
  return webgl2Support;
}

/** Tests only: forget the cached WebGL2 check. */
export function resetWebGL2SupportCache(): void {
  webgl2Support = null;
}

class MeshErrorBoundary extends Component<
  { onError: (error: unknown) => void; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export interface CompanionAvatarStageProps {
  /** The pixel portrait shown without WebGL2, without a configured avatar, or after a failed load. */
  pixelPortrait: React.ReactNode;
  /** `.mavatar` URL; `null` never mounts the player. */
  src: string | null;
  mood: CompanionMood;
  speechText: string;
  reducedMotion: boolean;
  /** Pointer activity over the popup (postpones dozing). */
  onInteraction: () => void;
  label?: string;
}

export function CompanionAvatarStage({
  pixelPortrait,
  src,
  mood,
  speechText,
  reducedMotion,
  onInteraction,
  label = 'Companion avatar',
}: CompanionAvatarStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const meshMode = Boolean(src) && !failed && supportsWebGL2();

  // Any pointer activity over the popup counts as interaction (the mood throttles it).
  const onInteractionRef = useRef(onInteraction);
  onInteractionRef.current = onInteraction;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const area: HTMLElement = stage.closest<HTMLElement>('[data-fui="companion-stage"]') ?? stage;
    const onActivity = () => onInteractionRef.current();
    area.addEventListener('pointermove', onActivity);
    area.addEventListener('pointerdown', onActivity);
    area.addEventListener('focusin', onActivity);
    return () => {
      area.removeEventListener('pointermove', onActivity);
      area.removeEventListener('pointerdown', onActivity);
      area.removeEventListener('focusin', onActivity);
    };
  }, []);

  return (
    <div
      ref={stageRef}
      data-testid="companion-avatar-stage"
      data-avatar-mode={meshMode ? 'mesh' : 'pixel'}
      data-avatar-configured={src ? 'true' : 'false'}
      data-mood={mood.mood}
      style={{
        position: 'relative',
        width: '100%',
        height: `${AVATAR_STAGE_HEIGHT_PX}px`,
        flexShrink: 0,
        overflow: 'hidden',
        backgroundColor: '#050814',
        borderBottom: `1px solid ${HAIRLINE}`,
        borderRadius: '0px',
      }}
    >
      {/* The ink splash: deliberately smooth art, like the mesh avatar. */}
      <div
        aria-hidden="true"
        data-avatar-backdrop="smooth"
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage: `url(${backdropUrl})`,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          borderRadius: '0px',
        }}
      />

      {meshMode ? (
        <MeshErrorBoundary onError={fail}>
          <Suspense fallback={null}>
            <MeshAvatarView
              src={src!}
              mood={mood}
              speechText={speechText}
              reducedMotion={reducedMotion}
              label={label}
              onReady={() => setReady(true)}
              onError={fail}
            />
          </Suspense>
        </MeshErrorBoundary>
      ) : (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: '0px',
          }}
        >
          {pixelPortrait}
        </div>
      )}

      <StageFrame />

      <div
        data-testid="companion-avatar-status"
        style={{
          position: 'absolute',
          left: '14px',
          bottom: '12px',
          padding: '2px 6px',
          backgroundColor: 'rgba(8, 8, 11, 0.72)',
          border: `1px solid ${HAIRLINE}`,
          color: INK,
          fontFamily: MONO,
          fontSize: '12px',
          letterSpacing: '0.06em',
          pointerEvents: 'none',
          borderRadius: '0px',
        }}
      >
        {meshMode && !ready ? 'MESH // LINKING' : `MOOD // ${mood.mood.toUpperCase()}`}
      </div>
    </div>
  );
}

/** A square hairline frame with orange corner brackets (0px corners). */
function StageFrame() {
  const bracket = (pos: React.CSSProperties, sides: React.CSSProperties) => (
    <span
      style={{
        position: 'absolute',
        width: '12px',
        height: '12px',
        borderColor: ORANGE,
        borderStyle: 'solid',
        borderWidth: 0,
        borderRadius: '0px',
        ...pos,
        ...sides,
      }}
    />
  );
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: '8px',
        border: `1px solid ${HAIRLINE}`,
        pointerEvents: 'none',
        borderRadius: '0px',
      }}
    >
      {bracket({ top: -1, left: -1 }, { borderTopWidth: 2, borderLeftWidth: 2 })}
      {bracket({ top: -1, right: -1 }, { borderTopWidth: 2, borderRightWidth: 2 })}
      {bracket({ bottom: -1, left: -1 }, { borderBottomWidth: 2, borderLeftWidth: 2 })}
      {bracket({ bottom: -1, right: -1 }, { borderBottomWidth: 2, borderRightWidth: 2 })}
    </div>
  );
}
