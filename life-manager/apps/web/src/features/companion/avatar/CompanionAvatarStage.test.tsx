import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompanionMood } from '../companionMood';

// The lazy chunk, replaced so jsdom never touches WebGL: renders a marker, or fails on demand.
const meshBehaviour = vi.hoisted(() => ({ mode: 'ok' as 'ok' | 'error' | 'throw' }));
vi.mock('./MeshAvatarView', () => ({
  default: (props: { src: string; onError: (e: unknown) => void; onReady?: () => void }) => {
    if (meshBehaviour.mode === 'throw') throw new Error('chunk exploded');
    React.useEffect(() => {
      if (meshBehaviour.mode === 'error') props.onError(new Error('bad avatar'));
      else props.onReady?.();
    }, []);
    return <div data-testid="companion-mesh-avatar" data-mesh-avatar="smooth" data-src={props.src} />;
  },
}));

import { CompanionAvatarStage, resetWebGL2SupportCache, supportsWebGL2 } from './CompanionAvatarStage';

const idle: CompanionMood = {
  mood: 'idle',
  expression: 'neutral',
  look: null,
  speaking: false,
  doze: false,
  followPointer: true,
};

function renderStage(src: string | null, mood: CompanionMood = idle) {
  return render(
    <section data-fui="companion-stage">
      <CompanionAvatarStage
        pixelPortrait={<canvas data-testid="companion-portrait-sprite" />}
        src={src}
        mood={mood}
        speechText=""
        reducedMotion={false}
        onInteraction={() => {}}
      />
    </section>,
  );
}

/** Pretend the browser has WebGL2 (jsdom has none). */
function fakeWebGL2() {
  vi.stubGlobal('WebGL2RenderingContext', function WebGL2RenderingContext() {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === 'webgl2' ? ({ getExtension: () => null } as unknown as RenderingContext) : null) as never);
  resetWebGL2SupportCache();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetWebGL2SupportCache();
  meshBehaviour.mode = 'ok';
});

describe('CompanionAvatarStage', () => {
  it('jsdom has no WebGL2: the pixel portrait stays, even with an avatar configured', () => {
    expect(supportsWebGL2()).toBe(false);
    renderStage('/assets/avatar.mavatar');
    const stage = screen.getByTestId('companion-avatar-stage');
    expect(stage.getAttribute('data-avatar-mode')).toBe('pixel');
    expect(stage.getAttribute('data-avatar-configured')).toBe('true');
    expect(screen.getByTestId('companion-portrait-sprite')).toBeTruthy();
    expect(screen.queryByTestId('companion-mesh-avatar')).toBeNull();
  });

  it('without a configured avatar it never mounts the player', () => {
    fakeWebGL2();
    renderStage(null);
    expect(screen.getByTestId('companion-avatar-stage').getAttribute('data-avatar-mode')).toBe('pixel');
    expect(screen.getByTestId('companion-portrait-sprite')).toBeTruthy();
    expect(screen.queryByTestId('companion-mesh-avatar')).toBeNull();
  });

  it('is a 360px, 0px-corner stage with the backdrop and the mood tag', () => {
    renderStage(null, { ...idle, mood: 'thinking', expression: 'halfLidded' });
    const stage = screen.getByTestId('companion-avatar-stage');
    expect(stage.style.height).toBe('360px');
    expect(stage.style.borderRadius).toBe('0px');
    expect(stage.getAttribute('data-mood')).toBe('thinking');
    const backdrop = stage.querySelector('[data-avatar-backdrop="smooth"]') as HTMLElement;
    expect(backdrop.style.backgroundImage).toContain('frieren-backdrop');
    expect(backdrop.style.backgroundSize).toBe('cover');
    expect(screen.getByTestId('companion-avatar-status').textContent).toBe('MOOD // THINKING');
  });

  it('with WebGL2 and an avatar it lazy-loads the smooth mesh avatar instead of the pixel portrait', async () => {
    fakeWebGL2();
    renderStage('/assets/avatar.mavatar');
    const mesh = await screen.findByTestId('companion-mesh-avatar');
    expect(mesh.getAttribute('data-src')).toBe('/assets/avatar.mavatar');
    expect(mesh.getAttribute('data-mesh-avatar')).toBe('smooth');
    expect(screen.getByTestId('companion-avatar-stage').getAttribute('data-avatar-mode')).toBe('mesh');
    expect(screen.queryByTestId('companion-portrait-sprite')).toBeNull();
  });

  it('falls back to the pixel portrait when the avatar fails to load', async () => {
    fakeWebGL2();
    meshBehaviour.mode = 'error';
    renderStage('/assets/avatar.mavatar');
    await waitFor(() => expect(screen.getByTestId('companion-portrait-sprite')).toBeTruthy());
    expect(screen.getByTestId('companion-avatar-stage').getAttribute('data-avatar-mode')).toBe('pixel');
    expect(screen.queryByTestId('companion-mesh-avatar')).toBeNull();
  });

  it('falls back to the pixel portrait when the player chunk throws', async () => {
    fakeWebGL2();
    meshBehaviour.mode = 'throw';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await act(async () => {
      renderStage('/assets/avatar.mavatar');
    });
    await waitFor(() => expect(screen.getByTestId('companion-portrait-sprite')).toBeTruthy());
    expect(screen.getByTestId('companion-avatar-stage').getAttribute('data-avatar-mode')).toBe('pixel');
  });
});
