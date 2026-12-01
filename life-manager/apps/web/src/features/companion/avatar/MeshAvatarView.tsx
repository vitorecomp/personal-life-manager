/**
 * The smooth mesh avatar of the popup stage (WebGL2, `mesh-avatar-react`). Loaded with `React.lazy`
 * the first time the popup opens, so the player and the runtime stay out of the main bundle.
 *
 * Drives the runtime from the mood (`companionMood.ts`): the expression through the element's
 * attribute; gaze overrides, pointer follow, doze, lip sync, idle motions and hair sway through the
 * runtime. Breathing and blinking are the runtime's own and run whatever `noIdle` /
 * `setAutoIdle` / `setAutoMotion` say (they only stop the random idle and gesture motions).
 * Removing the element (closing the popup) destroys the avatar; the element pauses it offscreen and
 * while the tab is hidden.
 */
import React, { useEffect, useRef, useState } from 'react';
import { MeshAvatar, type MeshAvatarElement, type MeshAvatarInstance } from 'mesh-avatar-react';
import type { CompanionMood } from '../companionMood';
import { createLipSyncFeeder, LIP_SYNC_INTERVAL_MS, type LipSyncFeeder } from '../lipSync';

/** The doze motion lasts 7.2 s: replay it while she keeps dozing. */
const DOZE_REPEAT_MS = 9_000;
/** The element is taller than the stage and raised a little, so `cover` frames head and shoulders
 * with her eyes above the middle of the stage. */
const FRAMING_HEIGHT_PCT = 125;
const FRAMING_TOP_PCT = -7;

export interface MeshAvatarViewProps {
  src: string;
  mood: CompanionMood;
  /** The streaming answer so far (`''` when nothing streams). */
  speechText: string;
  reducedMotion: boolean;
  label: string;
  onReady?: () => void;
  onError: (error: unknown) => void;
}

function safely(run: () => void): void {
  try {
    run();
  } catch {
    // The runtime may already be destroyed (popup closing): nothing to drive.
  }
}

const clamp = (v: number) => Math.max(-1, Math.min(1, v));

export default function MeshAvatarView({
  src,
  mood,
  speechText,
  reducedMotion,
  label,
  onReady,
  onError,
}: MeshAvatarViewProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const elementRef = useRef<MeshAvatarElement | null>(null);
  const [avatar, setAvatar] = useState<MeshAvatarInstance | null>(null);
  const moodRef = useRef(mood);
  moodRef.current = mood;
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const feederRef = useRef<LipSyncFeeder | null>(null);
  const speechRef = useRef(speechText);
  speechRef.current = speechText;
  const spokenLenRef = useRef(0);
  const wasDozingRef = useRef(false);

  // Gaze: the mood's look wins, then the pointer (when the mood lets her follow it), else released.
  const applyLookRef = useRef(() => {});
  applyLookRef.current = () => {
    if (!avatar) return;
    const { look, followPointer } = moodRef.current;
    const pointer = pointerRef.current;
    safely(() => {
      if (look) avatar.setParameters({ ...look }, 1);
      else if (pointer && followPointer)
        avatar.setParameters(
          { gazeX: pointer.x * 0.9, gazeY: pointer.y * 0.9, angleX: pointer.x * 12, angleY: pointer.y * 8 },
          1,
        );
      else avatar.setParameters({}, 0);
    });
  };

  const lookKey = mood.look
    ? `${mood.look.gazeX}:${mood.look.gazeY}:${mood.look.angleX}:${mood.look.angleY}`
    : 'none';
  useEffect(() => {
    applyLookRef.current();
  }, [avatar, lookKey, mood.followPointer]);

  // Pointer follow while the pointer is over the popup.
  useEffect(() => {
    const root = rootRef.current;
    if (!avatar || !root || reducedMotion) return undefined;
    const area: HTMLElement = root.closest<HTMLElement>('[data-fui="companion-stage"]') ?? root;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        applyLookRef.current();
      });
    };
    const onMove = (e: PointerEvent) => {
      const rect = root.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const faceY = rect.top + rect.height * 0.38;
      pointerRef.current = {
        x: clamp((e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)),
        y: clamp(-(e.clientY - faceY) / (rect.height * 0.6)),
      };
      schedule();
    };
    const onLeave = () => {
      pointerRef.current = null;
      schedule();
    };
    area.addEventListener('pointermove', onMove);
    area.addEventListener('pointerleave', onLeave);
    return () => {
      area.removeEventListener('pointermove', onMove);
      area.removeEventListener('pointerleave', onLeave);
      if (frame) window.cancelAnimationFrame(frame);
      pointerRef.current = null;
    };
  }, [avatar, reducedMotion]);

  // Idle gestures and hair sway: none with reduced motion; no gestures while dozing.
  useEffect(() => {
    if (!avatar) return;
    safely(() => {
      avatar.setAutoMotion(!reducedMotion && !mood.doze);
      avatar.setSwayGain(reducedMotion ? 0 : 1);
    });
  }, [avatar, reducedMotion, mood.doze]);

  // Doze: play the motion now and again while she keeps dozing; a nod when she wakes up.
  useEffect(() => {
    if (!avatar) return undefined;
    const wasDozing = wasDozingRef.current;
    wasDozingRef.current = mood.doze;
    if (!mood.doze) {
      if (wasDozing && !reducedMotion) safely(() => avatar.play('nod'));
      return undefined;
    }
    safely(() => avatar.play('doze'));
    const id = window.setInterval(() => safely(() => avatar.play('doze')), DOZE_REPEAT_MS);
    return () => window.clearInterval(id);
  }, [avatar, mood.doze, reducedMotion]);

  // Talking: the mouth follows the streamed text (vowels as kana), throttled by the feeder.
  useEffect(() => {
    if (!avatar || !mood.speaking) return undefined;
    safely(() => avatar.setSpeaking(true));
    const feeder = createLipSyncFeeder(
      (kana, options) => safely(() => avatar.speakKana(kana, options)),
      () => safely(() => avatar.stopLipSync()),
    );
    feederRef.current = feeder;
    feeder.push(speechRef.current.slice(spokenLenRef.current));
    spokenLenRef.current = speechRef.current.length;
    feeder.tick();
    const id = window.setInterval(() => feeder.tick(), LIP_SYNC_INTERVAL_MS);
    return () => {
      window.clearInterval(id);
      feeder.end();
      feederRef.current = null;
      safely(() => avatar.setSpeaking(false));
    };
  }, [avatar, mood.speaking]);

  useEffect(() => {
    if (speechText.length < spokenLenRef.current) spokenLenRef.current = 0;
    const delta = speechText.slice(spokenLenRef.current);
    spokenLenRef.current = speechText.length;
    if (delta) feederRef.current?.push(delta);
  }, [speechText]);

  return (
    <div
      ref={rootRef}
      data-testid="companion-mesh-avatar"
      data-mesh-avatar="smooth"
      data-mesh-avatar-ready={avatar ? 'true' : 'false'}
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', borderRadius: '0px' }}
    >
      <MeshAvatar
        ref={elementRef}
        src={src}
        fit="cover"
        expression={mood.expression}
        noIdle={reducedMotion || mood.doze}
        label={label}
        onLoad={(instance) => {
          setAvatar(instance);
          onReady?.();
        }}
        onError={onError}
        style={{
          position: 'absolute',
          top: `${FRAMING_TOP_PCT}%`,
          left: 0,
          width: '100%',
          height: `${FRAMING_HEIGHT_PCT}%`,
          aspectRatio: 'auto',
          borderRadius: '0px',
        }}
      />
    </div>
  );
}
