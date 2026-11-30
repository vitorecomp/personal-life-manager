import React, { useEffect, useState } from 'react';
import { TOWN_PROP_ATLAS, townPropStyle } from '@hermes/ui';
import type { TownLayout, TownProp } from './model';

interface TownSceneProps {
  layout: TownLayout;
  /** Width of the whole world strip (town + field), CSS px. */
  worldWidthPx: number;
  scale: number;
  /** CSS px from the scene bottom to the street surface. */
  groundPx: number;
  animate: boolean;
}

function CampfireProp({ prop, scale, groundPx, animate }: { prop: TownProp; scale: number; groundPx: number; animate: boolean }) {
  const rect = TOWN_PROP_ATLAS.campfire;
  const frames = rect.frames ?? 1;
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!animate || frames <= 1) return undefined;
    const id = window.setInterval(
      () => setFrame((f) => (f + 1) % frames),
      Math.round(1000 / (rect.fps ?? 8)),
    );
    return () => window.clearInterval(id);
  }, [animate, frames, rect.fps]);
  return (
    <span
      aria-hidden="true"
      data-town-prop="campfire"
      data-scale={scale}
      style={{
        ...townPropStyle('campfire', { scale, frame }),
        position: 'absolute',
        left: `${prop.x * scale}px`,
        bottom: `${groundPx}px`,
      }}
    />
  );
}

/**
 * The street: cobblestone tiles across the whole world strip (town and the field to its right)
 * and the town's props, each cropped from the atlas at an integer scale (never stretched).
 */
export const TownScene = React.memo(function TownScene({
  layout,
  worldWidthPx,
  scale,
  groundPx,
  animate,
}: TownSceneProps) {
  const ground = TOWN_PROP_ATLAS.ground;
  const tileW = ground.w * scale;
  const tileH = ground.h * scale;
  const tiles = Math.ceil(worldWidthPx / tileW) + 1;

  return (
    <>
      {layout.props.map((prop, i) =>
        prop.key === 'campfire' ? (
          <CampfireProp key={`${prop.key}-${i}`} prop={prop} scale={scale} groundPx={groundPx} animate={animate} />
        ) : (
          <span
            key={`${prop.key}-${i}`}
            aria-hidden="true"
            data-town-prop={prop.key}
            data-scale={scale}
            style={{
              ...townPropStyle(prop.key, { scale }),
              position: 'absolute',
              left: `${prop.x * scale}px`,
              bottom: `${groundPx}px`,
            }}
          />
        ),
      )}
      {Array.from({ length: tiles }, (_, i) => (
        <span
          key={`ground-${i}`}
          aria-hidden="true"
          data-town-prop="ground"
          data-scale={scale}
          style={{
            ...townPropStyle('ground', { scale }),
            position: 'absolute',
            left: `${i * tileW}px`,
            bottom: `${groundPx - tileH}px`,
          }}
        />
      ))}
    </>
  );
});
