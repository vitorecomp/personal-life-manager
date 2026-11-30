import React from 'react';
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion';
import { FUI_TOKENS } from '../tokens';

export type SystemApertureStatus = 'online' | 'syncing' | 'offline';

export interface SystemApertureLogoProps extends React.SVGProps<SVGSVGElement> {
  /** Pixel width/height of the square SVG (viewBox is locked to "0 0 200 200"); default 40 */
  size?: number;
  /** Backend/uplink health controlling the Layer 5 iris (#A8F040 online vs #F59E0B syncing/offline); default 'online' */
  status?: SystemApertureStatus;
  /** Dilates & rotates the Layer 4 6-blade mechanical shutter when Hermes or a Knight is thinking; default false */
  isThinking?: boolean;
  /** Accessible title; default 'Personal Life Manager system aperture' */
  title?: string;
}

// Drawn to read at 32 px (the header size): 200 units / 32 px = 6.25 units per pixel, so every radius
// and stroke below is a multiple of 6.25 and lands on whole pixels. No hairlines, no fine teeth: the
// old layer 2 (24-fin turbine) and layer 3 (36-tooth gear) blurred to noise at 32 px and are gone,
// but layers 4 and 5 keep their numbers so `data-layer` selectors stay stable.
const CX = 100;
const CY = 100;
const DEG = Math.PI / 180;
const PX = 6.25;

function polar(r: number, deg: number): [number, number] {
  const rad = deg * DEG;
  return [
    Number((CX + r * Math.cos(rad)).toFixed(3)),
    Number((CY + r * Math.sin(rad)).toFixed(3)),
  ];
}

function arcPath(r: number, startDeg: number, endDeg: number): string {
  const [x1, y1] = polar(r, startDeg);
  const [x2, y2] = polar(r, endDeg);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg >= startDeg ? 1 : 0;
  return `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} ${sweep} ${x2} ${y2}`;
}

/** Point where the ray from `p` along direction `d` (unit vector) leaves the circle of radius `r`. */
function rayToCircle(p: [number, number], d: [number, number], r: number): [number, number] {
  const px = p[0] - CX;
  const py = p[1] - CY;
  const b = px * d[0] + py * d[1];
  const c = px * px + py * py - r * r;
  const t = -b + Math.sqrt(b * b - c);
  return [Number((p[0] + t * d[0]).toFixed(3)), Number((p[1] + t * d[1]).toFixed(3))];
}

// Layer 1: a 2 px #F87C18 ring (r 13-15 px) broken by 2 px gaps at the four cardinal points.
const RING_R = 14 * PX;
const RING_W = 2 * PX;
const RING_GAP_DEG = 9;
const RETICLE_ARCS: ReadonlyArray<[number, number]> = [0, 90, 180, 270].map((deg) => [
  deg + RING_GAP_DEG / 2,
  deg + 90 - RING_GAP_DEG / 2,
]);

const BLADES = 6;
const SEAM_W = PX;

export function SystemApertureLogo({
  size = 40,
  status = 'online',
  isThinking = false,
  title = 'Personal Life Manager system aperture',
  style,
  ...rest
}: SystemApertureLogoProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const irisColor = status === 'online' ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.accentAmber;

  // Layer 4 tangent-line camera iris: a hexagonal opening (apothem rAp) whose six sides are extended
  // out to the shutter rim; each blade is the wedge between two consecutive extended sides. The
  // seam stroke eats half a pixel off the rim, so the visible blades end at 12 px (r = 75).
  // rAp is 3.5 px at rest and 4.5 px when dilated: the seams run at distance rAp from the centre, so
  // the axis-aligned ones (vertical at rest, horizontal once rotated 30°) sit on pixel centres.
  const rOut = 12 * PX + SEAM_W / 2;
  const rAp = isThinking ? 28.125 : 21.875;
  const rHex = rAp / Math.cos((180 / BLADES) * DEG);
  const hex = Array.from({ length: BLADES }, (_, k) => polar(rHex, -90 + k * (360 / BLADES)));

  return (
    <svg
      {...rest}
      width={size}
      height={size}
      viewBox="0 0 200 200"
      role="img"
      aria-label={title}
      data-fui="system-aperture-logo"
      data-status={status}
      data-thinking={isThinking ? 'true' : 'false'}
      data-reduced-motion={prefersReducedMotion ? 'true' : 'false'}
      style={{
        display: 'inline-block',
        flexShrink: 0,
        borderRadius: '0px',
        ...style,
      }}
    >
      <title>{title}</title>

      {/* Layer 1: #F87C18 outer reticle ring, gapped at the cardinal points */}
      <g data-layer="1" data-layer-name="outer-reticle">
        <circle cx={CX} cy={CY} r="100" fill={FUI_TOKENS.bgCarbon} />
        {RETICLE_ARCS.map(([sDeg, eDeg], idx) => (
          <path
            key={idx}
            data-reticle-arc={idx}
            d={arcPath(RING_R, sDeg, eDeg)}
            fill="none"
            stroke={FUI_TOKENS.accentOrange}
            strokeWidth={RING_W}
            strokeLinecap="butt"
          />
        ))}
      </g>

      {/* Layer 4: #F6F6F4 6-blade mechanical shutter with 1 px #08080B seams */}
      <g
        data-layer="4"
        data-layer-name="shutter-blades"
        data-thinking={isThinking ? 'true' : 'false'}
        data-aperture-radius={rAp}
        className={isThinking && !prefersReducedMotion ? 'fui-motion-spin' : undefined}
        transform={isThinking ? 'rotate(30 100 100)' : undefined}
        style={
          isThinking && !prefersReducedMotion
            ? {
                transformOrigin: '100px 100px',
                animation: 'fui-spin-cw 12s linear infinite',
              }
            : undefined
        }
      >
        {Array.from({ length: BLADES }).map((_, b) => {
          const v0 = hex[b];
          const v1 = hex[(b + 1) % BLADES];
          const v2 = hex[(b + 2) % BLADES];
          const len01 = Math.hypot(v1[0] - v0[0], v1[1] - v0[1]);
          const len12 = Math.hypot(v2[0] - v1[0], v2[1] - v1[1]);
          const d01: [number, number] = [(v1[0] - v0[0]) / len01, (v1[1] - v0[1]) / len01];
          const d12: [number, number] = [(v2[0] - v1[0]) / len12, (v2[1] - v1[1]) / len12];
          const p0 = rayToCircle(v1, d01, rOut);
          const p1 = rayToCircle(v2, d12, rOut);
          const d = `M ${v1[0]} ${v1[1]} L ${p0[0]} ${p0[1]} A ${rOut} ${rOut} 0 0 1 ${p1[0]} ${p1[1]} Z`;
          return (
            <path
              key={b}
              data-shutter-blade={b}
              d={d}
              fill={FUI_TOKENS.inkStark}
              stroke={FUI_TOKENS.bgCarbon}
              strokeWidth={SEAM_W}
              strokeLinejoin="miter"
            />
          );
        })}
      </g>

      {/* Layer 5: #A8F040 online / #F59E0B syncing-offline iris (2 px ring, r 1-3 px) around a dark pupil */}
      <g data-layer="5" data-layer-name="status-iris" data-status={status} data-iris-color={irisColor}>
        <circle
          data-iris-outer="true"
          cx={CX}
          cy={CY}
          r={2 * PX}
          fill="none"
          stroke={irisColor}
          strokeWidth={2 * PX}
        />
        <circle data-iris-pupil="true" cx={CX} cy={CY} r={PX} fill="#13171E" />
      </g>
    </svg>
  );
}
