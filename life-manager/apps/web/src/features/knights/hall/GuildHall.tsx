import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { usePrefersReducedMotion } from '@hermes/ui';
import type { AgentQuest, GuildKnight, GuildKnightState, GuildVisitor, KnightActivity } from '../guildTypes';
import { CHAMPION_GOLD, STATE_META, activityVerb, bannerCrests, knightLook, visitorLook, visitorTitle } from '../guildModel';
import { usePageVisible } from '../hooks/useGuildData';
import {
  AREA_LABELS,
  HALL_AREAS,
  MAX_ZOOM,
  SCENE_MARGIN,
  assignTargets,
  buildHallLayout,
  characterSortKey,
  clampCamera,
  fadedWallKeys,
  fitCamera,
  hallSizeFor,
  hitTest,
  knightArea,
  screenToScene,
  zoomAt,
  type Camera,
  type HallArea,
  type HallHit,
  type HallLayout,
  type HallSlot,
} from './hallModel';
import { alert, celebrate, createWalker, retarget, sendToDoor, stepWalker, walkerPose, type Walker } from './simulation';
import { GuildSpriteStore } from './sprites';
import { drawFloorLayer, drawOverlay, drawScene, type CharacterLabel, type RenderCharacter } from './renderer';

export interface HallSelection {
  kind: 'knight' | 'visitor';
  id: string;
}

export interface GuildHallProps {
  knights: readonly GuildKnight[];
  visitors: readonly GuildVisitor[];
  queue: readonly AgentQuest[];
  activity: Readonly<Record<string, KnightActivity>>;
  /** The first snapshot arrived: characters present then start in place, later ones walk in. */
  loaded: boolean;
  selected: HallSelection | null;
  onSelect: (selection: HallSelection | null) => void;
  onAreaClick: (area: HallArea) => void;
  councilIds: readonly string[];
  forgeKnightId: string | null;
  masked: boolean;
}

const VISITOR_PREFIX = 'v:';
const BACKDROP = '#0b0a10';
const FADE_PER_MS = 1 / 220;

/**
 * The isometric guild hall on a Canvas 2D: knights walk between areas as their runs change, visitors
 * come in through the door and sit in the tavern. Drag to pan, wheel to zoom at the cursor, [FIT] to
 * frame the hall; click a character to select it, an area to open it.
 */
export function GuildHall(props: GuildHallProps): React.ReactElement {
  const reducedMotion = usePrefersReducedMotion();
  const visible = usePageVisible();
  const size = hallSizeFor(props.knights.length);
  const layout = useMemo(() => buildHallLayout(props.knights.length), [size]); // eslint-disable-line react-hooks/exhaustive-deps

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const storeRef = useRef<GuildSpriteStore | null>(null);
  if (!storeRef.current) storeRef.current = new GuildSpriteStore();
  const walkersRef = useRef(new Map<string, Walker>());
  const layoutRef = useRef<HallLayout>(layout);
  const propsRef = useRef(props);
  propsRef.current = props;
  const frozenRef = useRef(reducedMotion);
  frozenRef.current = reducedMotion;
  const camRef = useRef<Camera>({ zoom: 2, x: 0, y: 0 });
  const autoFitRef = useRef(true);
  const viewRef = useRef({ w: 0, h: 0, dpr: 1 });
  const hoverRef = useRef<{ hit: HallHit; sx: number; sy: number } | null>(null);
  const floorRef = useRef<{ canvas: HTMLCanvasElement; ready: boolean } | null>(null);
  const sceneRef = useRef<HTMLCanvasElement | null>(null);
  const prevStatesRef = useRef(new Map<string, GuildKnightState>());
  const targetsRef = useRef<Map<string, HallSlot> | undefined>(undefined);
  const initializedRef = useRef(false);
  const fadeRef = useRef(new Map<string, number>());
  const lastRenderRef = useRef(0);
  const dragRef = useRef<{ x: number; y: number; camX: number; camY: number; moved: boolean; id: number } | null>(null);

  const characterList = useCallback((now: number): RenderCharacter[] => {
    const p = propsRef.current;
    const knights = new Map(p.knights.map((k) => [k.id, k]));
    const visitors = new Map(p.visitors.map((v) => [`${VISITOR_PREFIX}${v.session_id}`, v]));
    const out: RenderCharacter[] = [];
    for (const w of walkersRef.current.values()) {
      const k = knights.get(w.id);
      const v = k ? undefined : visitors.get(w.id);
      const look = k ? knightLook(k) : v ? visitorLook(v) : null;
      const lastLook = (w as Walker & { look?: ReturnType<typeof knightLook> }).look;
      const useLook = look ?? lastLook;
      if (!useLook) continue;
      (w as Walker & { look?: ReturnType<typeof knightLook> }).look = useLook;
      out.push({
        id: w.id,
        kind: w.kind,
        u: w.u,
        v: w.v,
        alpha: w.alpha,
        pose: walkerPose(w, now),
        sheetUrl: useLook.sheetUrl,
        crest: useLook.crest,
        fallbackSheetUrl: useLook.fallback?.sheetUrl,
        fallbackCrest: useLook.fallback?.crest,
        champion: Boolean(k?.is_champion),
        phase: w.phase,
      });
    }
    return out;
  }, []);

  const labelsFor = useCallback((chars: readonly RenderCharacter[], now: number): Map<string, CharacterLabel> => {
    const p = propsRef.current;
    const knights = new Map(p.knights.map((k) => [k.id, k]));
    const visitors = new Map(p.visitors.map((v) => [`${VISITOR_PREFIX}${v.session_id}`, v]));
    const hovered = hoverRef.current?.hit;
    const hoveredId = hovered && hovered.kind !== 'area' ? (hovered.kind === 'visitor' ? `${VISITOR_PREFIX}${hovered.id}` : hovered.id) : null;
    const selectedId = p.selected ? (p.selected.kind === 'visitor' ? `${VISITOR_PREFIX}${p.selected.id}` : p.selected.id) : null;
    const labels = new Map<string, CharacterLabel>();
    for (const c of chars) {
      const w = walkersRef.current.get(c.id);
      const focus = c.id === selectedId || c.id === hoveredId;
      const k = knights.get(c.id);
      if (k) {
        const working = k.state === 'working';
        const emote = w?.emote?.kind ?? (k.state === 'waiting' ? 'alert' : null);
        labels.set(c.id, {
          tag: working || focus ? `${k.is_champion ? '◆ ' : ''}${k.name}` : undefined,
          tagColor: c.id === selectedId ? '#F87C18' : k.is_champion ? CHAMPION_GOLD : k.crest_color,
          bubble: working && !w?.moving ? activityVerb(k, p.activity[k.id], Date.now()) : undefined,
          emote,
          champion: k.is_champion,
        });
        continue;
      }
      const v = visitors.get(c.id);
      if (v && focus) labels.set(c.id, { tag: visitorTitle(v, p.masked), tagColor: c.id === selectedId ? '#F87C18' : '#8A909E' });
    }
    return labels;
  }, []);

  const paint = useCallback(
    (now: number) => {
      const canvas = canvasRef.current;
      const store = storeRef.current;
      if (!canvas || !store) return;
      let ctx: CanvasRenderingContext2D | null = null;
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
      if (!ctx) return;
      const L = layoutRef.current;
      const { width, height } = L.bounds;
      if (!sceneRef.current) sceneRef.current = document.createElement('canvas');
      const scene = sceneRef.current;
      if (scene.width !== width || scene.height !== height) {
        scene.width = width;
        scene.height = height;
      }
      const sctx = scene.getContext('2d');
      if (!sctx) return;
      if (!floorRef.current || floorRef.current.canvas.width !== width || floorRef.current.canvas.height !== height) {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        floorRef.current = { canvas: c, ready: false };
      }
      if (!floorRef.current.ready) {
        const fctx = floorRef.current.canvas.getContext('2d');
        if (fctx) {
          fctx.imageSmoothingEnabled = false;
          floorRef.current.ready = drawFloorLayer(fctx, L, store);
        }
      }

      const frozen = frozenRef.current;
      const chars = characterList(now);
      // Wall fade toward its target (instant under reduced motion).
      const dt = lastRenderRef.current ? Math.min(100, now - lastRenderRef.current) : 16;
      lastRenderRef.current = now;
      // Only people standing or walking cut the wall away (not sleepers in the beds along it).
      const targets = fadedWallKeys(L, chars.filter((c) => c.alpha > 0.3 && !c.pose.lying && !c.pose.seated));
      const fades = fadeRef.current;
      for (const key of new Set([...fades.keys(), ...targets])) {
        const goal = targets.has(key) ? 1 : 0;
        const cur = fades.get(key) ?? 0;
        const next = frozen ? goal : goal > cur ? Math.min(goal, cur + dt * FADE_PER_MS) : Math.max(goal, cur - dt * FADE_PER_MS);
        if (next <= 0) fades.delete(key);
        else fades.set(key, next);
      }

      const p = propsRef.current;
      const hovered = hoverRef.current?.hit;
      const selectedId = p.selected ? (p.selected.kind === 'visitor' ? `${VISITOR_PREFIX}${p.selected.id}` : p.selected.id) : null;
      const hoveredId = hovered && hovered.kind !== 'area' ? (hovered.kind === 'visitor' ? `${VISITOR_PREFIX}${hovered.id}` : hovered.id) : null;
      drawScene(sctx, floorRef.current.ready ? floorRef.current.canvas : null, {
        layout: L,
        store,
        characters: chars,
        now,
        frozen,
        wallFade: fades,
        bannerCrests: bannerCrests(p.knights),
        questScrolls: Math.min(6, p.queue.length),
        urgentScrolls: p.queue.filter((q) => q.last_error).length,
        selectedId,
        hoveredId,
      });

      const view = viewRef.current;
      const cam = camRef.current;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = BACKDROP;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(scene, cam.x, cam.y, width * cam.zoom, height * cam.zoom);
      const hint = hoverRef.current?.hit?.kind === 'area' ? hoverRef.current : null;
      drawOverlay(ctx, {
        layout: L,
        camera: cam,
        dpr: view.dpr,
        characters: chars,
        labels: labelsFor(chars, now),
        areaHint: hint && hint.hit?.kind === 'area' ? { text: AREA_LABELS[hint.hit.area], x: hint.sx, y: hint.sy } : null,
      });
    },
    [characterList, labelsFor],
  );

  // A canvas that can't draw (old browser, test double) must never take the page down.
  const render = useCallback(
    (now: number) => {
      try {
        paint(now);
      } catch {
        // Nothing to draw with.
      }
    },
    [paint],
  );

  const renderNow = useCallback(() => render(typeof performance !== 'undefined' ? performance.now() : Date.now()), [render]);

  // Props → walkers (targets, emotes, arrivals, departures).
  useEffect(() => {
    const now = performance.now();
    const walkers = walkersRef.current;
    if (layoutRef.current !== layout) {
      layoutRef.current = layout;
      floorRef.current = null;
      fadeRef.current.clear();
      walkers.clear();
      targetsRef.current = undefined;
      // A bigger (or smaller) hall: everyone starts in place again.
      initializedRef.current = false;
      if (autoFitRef.current) {
        const view = viewRef.current;
        if (view.w > 0) camRef.current = fitCamera(view.w, view.h, layout.bounds.width, layout.bounds.height, MAX_ZOOM, SCENE_MARGIN);
      }
    }
    if (!props.loaded && !initializedRef.current) return;
    const initial = walkers.size === 0 && !initializedRef.current;
    const visitorIds = props.visitors.map((v) => `${VISITOR_PREFIX}${v.session_id}`);
    const targets = assignTargets(layout, props.knights, visitorIds, {
      councilIds: props.councilIds,
      forgeKnightId: props.forgeKnightId,
      previous: targetsRef.current,
    });
    targetsRef.current = targets;
    const present = new Set<string>();
    for (const k of props.knights) {
      present.add(k.id);
      const slot = targets.get(k.id)!;
      const prev = prevStatesRef.current.get(k.id);
      let w = walkers.get(k.id);
      if (!w) {
        w = createWalker(k.id, 'knight', slot, layout, { enterAtDoor: !initial && initializedRef.current, reducedMotion });
        walkers.set(k.id, w);
      } else {
        if (prev && prev !== k.state) {
          if ((prev === 'working' || prev === 'waiting') && k.state === 'idle') celebrate(w, now, reducedMotion);
          else if (k.state === 'waiting') alert(w, now, 'alert');
          else if (k.state === 'failed') alert(w, now, 'error');
        }
        retarget(w, slot, layout, now, reducedMotion);
      }
      prevStatesRef.current.set(k.id, k.state);
    }
    for (const id of visitorIds) {
      present.add(id);
      const slot = targets.get(id)!;
      const w = walkers.get(id);
      if (!w) walkers.set(id, createWalker(id, 'visitor', slot, layout, { enterAtDoor: !initial, reducedMotion }));
      else {
        w.leaving = false;
        w.gone = false;
        retarget(w, slot, layout, now, reducedMotion);
      }
    }
    for (const [id, w] of walkers) {
      if (present.has(id)) continue;
      if (w.kind === 'visitor') {
        if (!w.leaving) sendToDoor(w, layout, now, reducedMotion);
        if (w.gone) walkers.delete(id);
      } else {
        walkers.delete(id);
        prevStatesRef.current.delete(id);
      }
    }
    initializedRef.current = true;
    renderNow();
  }, [layout, props.knights, props.visitors, props.councilIds, props.forgeKnightId, props.loaded, reducedMotion, renderNow]);

  // Redraw on selection / privacy changes (labels) even when frozen.
  useEffect(() => {
    renderNow();
  }, [props.selected, props.masked, props.activity, props.queue, renderNow]);

  // Animation loop: runs while visible and motion is allowed; frozen mode redraws on demand.
  useEffect(() => {
    const store = storeRef.current!;
    store.onChange = () => {
      if (floorRef.current) floorRef.current.ready = false;
      renderNow();
    };
    if (reducedMotion || !visible || typeof window.requestAnimationFrame !== 'function') {
      renderNow();
      const id = window.setInterval(() => {
        const now = performance.now();
        for (const w of walkersRef.current.values()) stepWalker(w, 0, now, layoutRef.current);
        renderNow();
      }, 1000);
      return () => {
        window.clearInterval(id);
        store.onChange = null;
      };
    }
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(100, Math.max(0, t - last));
      last = t;
      for (const [id, w] of walkersRef.current) {
        stepWalker(w, dt, t, layoutRef.current);
        if (w.gone) walkersRef.current.delete(id);
      }
      render(t);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(raf);
      store.onChange = null;
    };
  }, [reducedMotion, visible, render, renderNow]);

  // Canvas size follows its box (device pixels, so integer zoom stays crisp on HiDPI).
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return undefined;
    const measure = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = typeof window.devicePixelRatio === 'number' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      viewRef.current = { w, h, dpr };
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const L = layoutRef.current;
      camRef.current = autoFitRef.current
        ? fitCamera(w, h, L.bounds.width, L.bounds.height, MAX_ZOOM, SCENE_MARGIN)
        : clampCamera(camRef.current, w, h, L.bounds.width, L.bounds.height);
      renderNow();
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [renderNow]);

  const toDevice = (e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const dpr = viewRef.current.dpr;
    return { x: (e.clientX - rect.left) * dpr, y: (e.clientY - rect.top) * dpr };
  };

  const hitAt = (sx: number, sy: number): HallHit => {
    const L = layoutRef.current;
    const scene = screenToScene(camRef.current, sx, sy);
    const now = performance.now();
    const chars = characterList(now)
      .filter((c) => c.alpha > 0.3)
      .map((c) => ({
        id: c.kind === 'visitor' ? c.id.slice(VISITOR_PREFIX.length) : c.id,
        kind: c.kind,
        u: c.u,
        v: c.v,
        z: characterSortKey({ u: c.u, v: c.v, slotZ: c.pose.slotZ }),
        lying: c.pose.lying,
      }));
    return hitTest(L, chars, scene.x - L.bounds.originX, scene.y - L.bounds.originY);
  };

  const setCamera = (cam: Camera) => {
    const { w, h } = viewRef.current;
    const L = layoutRef.current;
    camRef.current = clampCamera(cam, w, h, L.bounds.width, L.bounds.height);
    autoFitRef.current = false;
    renderNow();
  };

  const zoomStep = (direction: 1 | -1) => {
    const { w, h } = viewRef.current;
    setCamera(zoomAt(camRef.current, w / 2, h / 2, direction));
  };

  const fit = () => {
    const { w, h } = viewRef.current;
    const L = layoutRef.current;
    autoFitRef.current = true;
    camRef.current = fitCamera(w, h, L.bounds.width, L.bounds.height, MAX_ZOOM, SCENE_MARGIN);
    renderNow();
  };

  // Wheel zoom at the cursor (non-passive so the page doesn't scroll).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const p = toDevice(e);
      setCamera(zoomAt(camRef.current, p.x, p.y, e.deltaY < 0 ? 1 : -1));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const p = toDevice(e);
    dragRef.current = { x: p.x, y: p.y, camX: camRef.current.x, camY: camRef.current.y, moved: false, id: e.pointerId };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom / synthetic events
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const p = toDevice(e);
    const drag = dragRef.current;
    if (drag) {
      const dx = p.x - drag.x;
      const dy = p.y - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 4 * viewRef.current.dpr) drag.moved = true;
      if (drag.moved) {
        e.currentTarget.style.cursor = 'grabbing';
        setCamera({ zoom: camRef.current.zoom, x: Math.round(drag.camX + dx), y: Math.round(drag.camY + dy) });
        return;
      }
    }
    const hit = hitAt(p.x, p.y);
    const prev = hoverRef.current?.hit;
    hoverRef.current = hit ? { hit, sx: p.x, sy: p.y } : null;
    e.currentTarget.style.cursor = hit ? 'pointer' : 'grab';
    const same = JSON.stringify(prev ?? null) === JSON.stringify(hit ?? null);
    if (!same || hit?.kind === 'area') renderNow();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    e.currentTarget.style.cursor = 'grab';
    if (drag && drag.moved) return;
    const p = toDevice(e);
    const hit = hitAt(p.x, p.y);
    if (!hit) props.onSelect(null);
    else if (hit.kind === 'area') props.onAreaClick(hit.area);
    else props.onSelect({ kind: hit.kind, id: hit.id });
  };

  const onPointerLeave = () => {
    if (hoverRef.current) {
      hoverRef.current = null;
      renderNow();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const step = 48 * viewRef.current.dpr;
    const cam = camRef.current;
    if (e.key === '+' || e.key === '=') zoomStep(1);
    else if (e.key === '-' || e.key === '_') zoomStep(-1);
    else if (e.key === '0' || e.key.toLowerCase() === 'f') fit();
    else if (e.key === 'ArrowLeft') setCamera({ ...cam, x: cam.x + step });
    else if (e.key === 'ArrowRight') setCamera({ ...cam, x: cam.x - step });
    else if (e.key === 'ArrowUp') setCamera({ ...cam, y: cam.y + step });
    else if (e.key === 'ArrowDown') setCamera({ ...cam, y: cam.y - step });
    else if (e.key === 'Escape') props.onSelect(null);
    else return;
    e.preventDefault();
  };

  const areaCounts = useMemo(() => {
    const counts = new Map<HallArea, number>();
    for (const k of props.knights) {
      const a = knightArea(k, { councilIds: props.councilIds, forgeKnightId: props.forgeKnightId });
      counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    counts.set('tavern', (counts.get('tavern') ?? 0) + props.visitors.length);
    return counts;
  }, [props.knights, props.visitors, props.councilIds, props.forgeKnightId]);

  return (
    <div className="guild-hall" data-testid="guild-hall" data-hall-size={layout.size} ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="guild-hall__canvas"
        data-testid="guild-hall-canvas"
        data-pixel-art="guild-hall"
        tabIndex={0}
        role="img"
        aria-label={`Guild hall (${layout.size}): ${props.knights.length} knights, ${props.visitors.length} visitors. Drag to pan, wheel or +/- to zoom, F to fit.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerLeave}
        onKeyDown={onKeyDown}
      />
      <div className="guild-hall__controls">
        <button type="button" className="guild-btn guild-btn--icon" data-testid="guild-zoom-out" aria-label="Zoom out" onClick={() => zoomStep(-1)}>
          −
        </button>
        <button type="button" className="guild-btn guild-btn--icon" data-testid="guild-zoom-in" aria-label="Zoom in" onClick={() => zoomStep(1)}>
          +
        </button>
        <button type="button" className="guild-btn" data-testid="guild-fit" onClick={fit}>
          [FIT]
        </button>
      </div>
      <ul className="guild-sr-only" data-testid="guild-hall-roster">
        {props.knights.map((k) => {
          const area = knightArea(k, { councilIds: props.councilIds, forgeKnightId: props.forgeKnightId });
          return (
            <li key={k.id} data-zone={area} data-knight-id={k.id}>
              <button type="button" onClick={() => props.onSelect({ kind: 'knight', id: k.id })}>
                {k.name}: {STATE_META[k.state]?.label ?? k.state} at the {AREA_LABELS[area].toLowerCase()}
              </button>
            </li>
          );
        })}
        {props.visitors.map((v) => (
          <li key={v.session_id} data-zone="tavern" data-visitor-id={v.session_id}>
            <button type="button" onClick={() => props.onSelect({ kind: 'visitor', id: v.session_id })}>
              Visitor {visitorTitle(v, props.masked)} in the tavern
            </button>
          </li>
        ))}
        {HALL_AREAS.map((a) => (
          <li key={a} data-zone={a}>
            <button type="button" onClick={() => props.onAreaClick(a)}>
              {AREA_LABELS[a]} ({areaCounts.get(a) ?? 0})
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
