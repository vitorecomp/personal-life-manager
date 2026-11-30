import {
  FRIEREN_CHIBI_SHEET_URL,
  FRIEREN_CHIBI_SPRITE,
  type SpriteSheetDescriptor,
} from '@hermes/ui';

/** One adventurer of the top-bar party. The lane lays out, moves and fires for every member. */
export interface PartyMember {
  id: string;
  name: string;
  descriptor: SpriteSheetDescriptor;
  sheetUrl: string;
  /** Battle formation: native px behind the leader (0 = leader, in front). */
  formationOffset: number;
  attack: {
    /** Time between two bolts while the party has a target. */
    intervalMs: number;
    /** Delay of this member's first bolt (staggers several members). */
    firstDelayMs: number;
    /** Bolt colours: core and trail. */
    color: string;
    trail: string;
    /** Where the bolt leaves from, relative to the frame's bottom-centre (native px; y up). */
    originX: number;
    originY: number;
  };
}

/** Today only Frieren; the lane is written for any number of members. */
export const PARTY: readonly PartyMember[] = [
  {
    id: 'frieren',
    name: 'Frieren',
    descriptor: FRIEREN_CHIBI_SPRITE,
    sheetUrl: FRIEREN_CHIBI_SHEET_URL,
    formationOffset: 0,
    attack: {
      intervalMs: 3000,
      firstDelayMs: 600,
      color: '#FF5A4E',
      trail: '#F87C18',
      originX: 13,
      originY: 27,
    },
  },
];

/** Stable fallback object for the chibi (PixelSprite restarts when this identity changes). */
export const FRIEREN_CHIBI_FALLBACK = {
  descriptor: FRIEREN_CHIBI_SPRITE,
  sheetUrl: FRIEREN_CHIBI_SHEET_URL,
} as const;
