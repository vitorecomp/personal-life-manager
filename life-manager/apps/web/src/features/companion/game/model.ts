/**
 * Pure rules of the top-bar idle game (no React, no timers): which tasks form today's monster
 * wave, how much health they have and how much the focus timer has dealt, which sprite each one
 * gets, the derived XP / level, the town street layout and Frieren's wander plans.
 *
 * Units: health and damage are seconds of focus; town geometry is in native sprite pixels
 * (multiply by the render scale), x = left edge of a prop or bottom-centre of a character.
 */
import {
  GAME_MONSTER_FALLBACKS,
  GAME_MONSTER_KEYS,
  TOWN_PROP_ATLAS,
  type GameMonsterKey,
  type TownPropKey,
} from '@hermes/ui';
import type { TodoTask } from '../../todos';
import type { GameAsset } from './api';

// ---------------------------------------------------------------------------
// Local calendar dates
// ---------------------------------------------------------------------------

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` of `date` in the browser's time zone (never UTC). */
export function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** A `scheduled_date` is already a calendar date (`YYYY-MM-DD`, possibly with a time suffix). */
export function scheduledDateKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const head = String(raw).slice(0, 10);
  return DATE_ONLY_RE.test(head) ? head : null;
}

/** A `due_date` is an instant (RFC 3339): its calendar date is the local one. A bare date stays as is. */
export function dueDateKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = String(raw).trim();
  if (DATE_ONLY_RE.test(text)) return text;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : localDateKey(new Date(ms));
}

// ---------------------------------------------------------------------------
// Wave selection
// ---------------------------------------------------------------------------

export type WaveTask = Pick<
  TodoTask,
  | 'id'
  | 'title'
  | 'status'
  | 'priority'
  | 'energy_level'
  | 'scheduled_date'
  | 'due_date'
  | 'estimated_minutes'
  | 'actual_seconds'
>;

export type MonsterEnergy = 'quick' | 'shallow' | 'deep';
export type MonsterTier = 'normal' | 'elite' | 'boss';

export interface TimerSnapshot {
  running: boolean;
  taskId: string | null;
  /** Seconds the running session has lasted so far (live, not just at fetch time). */
  elapsedSeconds: number;
}

export const NO_TIMER: TimerSnapshot = { running: false, taskId: null, elapsedSeconds: 0 };

export interface WaveMonster {
  task: WaveTask;
  overdue: boolean;
  energy: MonsterEnergy | null;
  tier: MonsterTier;
  maxHp: number;
  damage: number;
  /** Remaining health; never below 1 while the task is open. */
  hp: number;
  /** Damage reached the estimate: stuck at 1 HP until the task is completed. */
  enraged: boolean;
  /** The task whose timer is running (the party's target). */
  isTarget: boolean;
}

export interface Wave {
  /** Every monster of the wave, in fighting order. */
  monsters: WaveMonster[];
  /** The ones on the field (front of the queue). */
  visible: WaveMonster[];
  /** How many more wait off-screen. */
  queued: number;
}

export const WAVE_MAX_VISIBLE = 5;

const CLOSED_STATUSES = new Set(['done', 'canceled']);

export function isOpenTask(task: Pick<WaveTask, 'status'>): boolean {
  return !CLOSED_STATUSES.has(String(task.status));
}

/**
 * Overdue: the due date is before local today, or (without a due date) the scheduled day has
 * passed. A task scheduled in the past but due later is carried over, not overdue.
 */
export function isTaskOverdue(task: WaveTask, todayKey: string): boolean {
  const due = dueDateKey(task.due_date);
  if (due) return due < todayKey;
  const scheduled = scheduledDateKey(task.scheduled_date);
  return scheduled !== null && scheduled < todayKey;
}

/**
 * In today's wave: open and scheduled for today (or carried over from an earlier day), due
 * today, or overdue. The task whose timer is running always joins, so the party fights what
 * you are actually working on.
 */
export function isTaskInWave(task: WaveTask, todayKey: string, runningTaskId: string | null): boolean {
  if (!isOpenTask(task)) return false;
  if (runningTaskId && task.id === runningTaskId) return true;
  const scheduled = scheduledDateKey(task.scheduled_date);
  if (scheduled !== null && scheduled <= todayKey) return true;
  const due = dueDateKey(task.due_date);
  return due !== null && due <= todayKey;
}

const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

function priorityRank(priority: string): number {
  return PRIORITY_RANK[String(priority)] ?? 2;
}

export function taskTier(priority: string): MonsterTier {
  if (priority === 'urgent') return 'boss';
  if (priority === 'high') return 'elite';
  return 'normal';
}

export function taskEnergy(energy: string | null | undefined): MonsterEnergy | null {
  return energy === 'quick' || energy === 'shallow' || energy === 'deep' ? energy : null;
}

/** Default health (minutes) by energy when a task has no estimate. */
export const DEFAULT_HP_MINUTES: Readonly<Record<MonsterEnergy | 'unknown', number>> = {
  quick: 15,
  shallow: 30,
  deep: 60,
  unknown: 30,
};

/** Max health in seconds: the estimate, or the energy default. */
export function taskMaxHp(task: Pick<WaveTask, 'estimated_minutes' | 'energy_level'>): number {
  const est = Number(task.estimated_minutes);
  if (Number.isFinite(est) && est > 0) return Math.round(est * 60);
  return DEFAULT_HP_MINUTES[taskEnergy(task.energy_level) ?? 'unknown'] * 60;
}

/** Seconds of focus dealt: logged time plus the running session when it is this task's. */
export function taskDamage(task: Pick<WaveTask, 'id' | 'actual_seconds'>, timer: TimerSnapshot): number {
  const logged = Math.max(0, Number(task.actual_seconds) || 0);
  const live =
    timer.running && timer.taskId !== null && timer.taskId === task.id
      ? Math.max(0, Math.floor(timer.elapsedSeconds))
      : 0;
  return logged + live;
}

export function monsterHealth(
  task: WaveTask,
  timer: TimerSnapshot,
): { maxHp: number; damage: number; hp: number; enraged: boolean } {
  const maxHp = taskMaxHp(task);
  const damage = taskDamage(task, timer);
  const enraged = damage >= maxHp;
  return { maxHp, damage, hp: enraged ? 1 : maxHp - damage, enraged };
}

function dueSortValue(task: WaveTask): number {
  const raw = task.due_date;
  if (!raw) return Number.POSITIVE_INFINITY;
  const text = String(raw).trim();
  const ms = DATE_ONLY_RE.test(text) ? Date.parse(`${text}T23:59:59`) : Date.parse(text);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/**
 * Today's wave, in fighting order: the running-timer task first, then overdue, then priority
 * (urgent > high > medium > low), then due date (earliest first, undated last).
 */
export function selectWave(
  tasks: readonly WaveTask[] | null | undefined,
  options: { now: Date; timer?: TimerSnapshot; maxVisible?: number },
): Wave {
  const timer = options.timer ?? NO_TIMER;
  const todayKey = localDateKey(options.now);
  const runningTaskId = timer.running ? timer.taskId : null;
  const maxVisible = Math.max(0, options.maxVisible ?? WAVE_MAX_VISIBLE);

  const monsters: WaveMonster[] = (tasks ?? [])
    .filter((t) => t && t.id && isTaskInWave(t, todayKey, runningTaskId))
    .map((task) => ({
      task,
      overdue: isTaskOverdue(task, todayKey),
      energy: taskEnergy(task.energy_level),
      tier: taskTier(task.priority),
      ...monsterHealth(task, timer),
      isTarget: runningTaskId !== null && task.id === runningTaskId,
    }));

  monsters.sort((a, b) => {
    if (a.isTarget !== b.isTarget) return a.isTarget ? -1 : 1;
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    const pr = priorityRank(a.task.priority) - priorityRank(b.task.priority);
    if (pr !== 0) return pr;
    const dueA = dueSortValue(a.task);
    const dueB = dueSortValue(b.task);
    if (dueA !== dueB) return dueA < dueB ? -1 : 1;
    return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
  });

  const visible = monsters.slice(0, maxVisible);
  return { monsters, visible, queued: monsters.length - visible.length };
}

// ---------------------------------------------------------------------------
// Monster sprite choice
// ---------------------------------------------------------------------------

export type MonsterSpriteChoice =
  | { source: 'asset'; asset: GameAsset }
  | { source: 'fallback'; key: GameMonsterKey };

/** Small stable string hash (FNV-1a), so a task keeps the same sprite between renders. */
export function stableHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

interface ChoiceCandidate {
  energy: string;
  tier: string;
}

/**
 * The candidates for a monster, most specific first:
 * 1. this tier and this energy, 2. this tier and energy `any`, 3. this energy (any tier),
 * 4. energy `any` (any tier). A task without an energy counts as `shallow` (same default health).
 */
function pickCandidates<T extends ChoiceCandidate>(
  pool: readonly T[],
  energy: MonsterEnergy,
  tier: MonsterTier,
): T[] {
  const steps: Array<(c: T) => boolean> = [
    (c) => c.tier === tier && c.energy === energy,
    (c) => c.tier === tier && c.energy === 'any',
    (c) => c.energy === energy,
    (c) => c.energy === 'any',
  ];
  for (const step of steps) {
    const found = pool.filter(step);
    if (found.length > 0) return found;
  }
  return [];
}

/**
 * Which sprite a task's monster wears: enabled API assets matched on energy and tier (urgent →
 * boss, high → elite, else normal) with the fallback chain above, then the bundled
 * placeholders through the same chain (also when the API failed: pass `null`).
 * Among equally good candidates the task id picks one, stably.
 */
export function chooseMonster(
  monster: { taskId: string; energy: MonsterEnergy | null; tier: MonsterTier },
  assets: readonly GameAsset[] | null | undefined,
): MonsterSpriteChoice {
  const energy = monster.energy ?? 'shallow';
  const hash = stableHash(monster.taskId);
  const enabled = (assets ?? []).filter((a) => a && a.enabled);
  const fromApi = pickCandidates(enabled, energy, monster.tier);
  if (fromApi.length > 0) {
    return { source: 'asset', asset: fromApi[hash % fromApi.length]! };
  }
  const fallbacks = GAME_MONSTER_KEYS.map((key) => GAME_MONSTER_FALLBACKS[key]);
  const fromBundle = pickCandidates(fallbacks, energy, monster.tier);
  const chosen = fromBundle.length > 0 ? fromBundle[hash % fromBundle.length]! : fallbacks[0]!;
  return { source: 'fallback', key: chosen.key };
}

// ---------------------------------------------------------------------------
// XP & level (derived from existing data, nothing stored)
// ---------------------------------------------------------------------------

/** XP for each completed task (all time). Focus is worth 1 XP per minute. */
export const XP_PER_COMPLETED_TASK = 25;
/**
 * Level curve: reaching level `n` takes `LEVEL_XP_BASE * (n - 1) ^ LEVEL_XP_EXPONENT` XP in total,
 * so each level costs more than the last. At ~300 XP a day (3 h focus + 5 tasks): L2 on day 1,
 * L4 ~day 3, L6 ~day 7, L9 ~day 17, L13 ~day 35, L20 ~day 80.
 */
export const LEVEL_XP_BASE = 120;
export const LEVEL_XP_EXPONENT = 1.8;
export const MAX_LEVEL = 99;

interface SessionLike {
  ended_at?: string | null;
  duration_seconds?: number | null;
}

/** Seconds of focus across ended sessions (the running one is not counted until it ends). */
export function focusedSecondsFromSessions(sessions: readonly SessionLike[] | null | undefined): number {
  let total = 0;
  for (const s of sessions ?? []) {
    if (!s || !s.ended_at) continue;
    const d = Number(s.duration_seconds);
    if (Number.isFinite(d) && d > 0) total += d;
  }
  return total;
}

export function computeXp(input: { focusedSeconds: number; completedTasks: number }): number {
  const minutes = Math.floor(Math.max(0, input.focusedSeconds) / 60);
  return minutes + XP_PER_COMPLETED_TASK * Math.max(0, Math.floor(input.completedTasks));
}

/** Total XP needed to reach `level` (level 1 needs 0). */
export function totalXpForLevel(level: number): number {
  const n = Math.min(MAX_LEVEL, Math.max(1, Math.floor(level)));
  return Math.round(LEVEL_XP_BASE * Math.pow(n - 1, LEVEL_XP_EXPONENT));
}

export function levelForXp(xp: number): number {
  const safe = Math.max(0, Number.isFinite(xp) ? xp : 0);
  let level = Math.floor(Math.pow(safe / LEVEL_XP_BASE, 1 / LEVEL_XP_EXPONENT)) + 1;
  level = Math.min(MAX_LEVEL, Math.max(1, level));
  // Guard the float estimate against the rounded thresholds.
  while (level > 1 && totalXpForLevel(level) > safe) level -= 1;
  while (level < MAX_LEVEL && totalXpForLevel(level + 1) <= safe) level += 1;
  return level;
}

export interface LevelProgress {
  level: number;
  xp: number;
  levelStartXp: number;
  /** XP total that reaches the next level (`null` at the cap). */
  nextLevelXp: number | null;
  /** 0..1 of the way to the next level. */
  progress: number;
}

export function levelProgress(xp: number): LevelProgress {
  const safe = Math.max(0, Math.floor(Number.isFinite(xp) ? xp : 0));
  const level = levelForXp(safe);
  const levelStartXp = totalXpForLevel(level);
  if (level >= MAX_LEVEL) {
    return { level, xp: safe, levelStartXp, nextLevelXp: null, progress: 1 };
  }
  const nextLevelXp = totalXpForLevel(level + 1);
  const span = Math.max(1, nextLevelXp - levelStartXp);
  return { level, xp: safe, levelStartXp, nextLevelXp, progress: (safe - levelStartXp) / span };
}

// ---------------------------------------------------------------------------
// Town: unlocks and street layout
// ---------------------------------------------------------------------------

export type TownBuildingKey =
  | 'tent'
  | 'campfire'
  | 'cottage'
  | 'well'
  | 'market_stall'
  | 'library'
  | 'mage_tower';

/** Buildings and the level that unlocks them (tunable). Street order is this order. */
export const TOWN_BUILDING_UNLOCKS: ReadonlyArray<{ key: TownBuildingKey; level: number }> = [
  { key: 'tent', level: 1 },
  { key: 'campfire', level: 1 },
  { key: 'cottage', level: 2 },
  { key: 'well', level: 4 },
  { key: 'market_stall', level: 6 },
  { key: 'library', level: 9 },
  { key: 'mage_tower', level: 13 },
];

type DecorKey = Extract<TownPropKey, 'tree_round' | 'tree_tall' | 'barrel' | 'lamppost' | 'bench' | 'fence'>;

/** Decor that fills the gaps between buildings, with its pick weight. */
const DECOR_WEIGHTS: ReadonlyArray<{ key: DecorKey; weight: number }> = [
  { key: 'tree_round', weight: 4 },
  { key: 'tree_tall', weight: 3 },
  { key: 'fence', weight: 3 },
  { key: 'barrel', weight: 2 },
  { key: 'lamppost', weight: 2 },
  { key: 'bench', weight: 2 },
];

export function unlockedBuildings(level: number): TownBuildingKey[] {
  return TOWN_BUILDING_UNLOCKS.filter((b) => level >= b.level).map((b) => b.key);
}

export interface TownProp {
  key: TownPropKey;
  /** Left edge, native px from the lane's left edge. */
  x: number;
  w: number;
  h: number;
}

export interface TownPerch {
  /** Where a character's bottom-centre goes, native px. */
  x: number;
  /** Height of the standing surface above the street, native px. */
  elevation: number;
  prop: TownPropKey;
}

export interface TownLayout {
  widthNative: number;
  level: number;
  props: TownProp[];
  perches: TownPerch[];
  /** Range of x a character may walk to on the street. */
  walkMinX: number;
  walkMaxX: number;
}

/** Deterministic PRNG (mulberry32): same seed, same sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function propSize(key: TownPropKey): { w: number; h: number } {
  const rect = TOWN_PROP_ATLAS[key];
  return { w: rect.w, h: rect.h };
}

const MIN_BUILDING_GAP = 4;
/** Room a building wants around it before the street gets another (repeated) cottage. */
const BUILDING_ROOM = 56;
const MAX_EXTRA_COTTAGES = 5;
const CAMPFIRE_GAP = 3;
const DECOR_SPACING_MIN = 2;
const DECOR_SPACING_MAX = 6;

function pickDecor(rng: () => number, maxWidth: number): DecorKey | null {
  const fitting = DECOR_WEIGHTS.filter((d) => propSize(d.key).w <= maxWidth);
  if (fitting.length === 0) return null;
  const total = fitting.reduce((sum, d) => sum + d.weight, 0);
  let roll = rng() * total;
  for (const d of fitting) {
    roll -= d.weight;
    if (roll < 0) return d.key;
  }
  return fitting[fitting.length - 1]!.key;
}

/** Decor pieces filling `[start, start + width)`, centred, never overlapping. */
function fillGap(start: number, width: number, seed: number): TownProp[] {
  const rng = mulberry32(seed);
  const pieces: TownProp[] = [];
  let cursor = 0;
  while (cursor < width) {
    const key = pickDecor(rng, width - cursor);
    if (!key) break;
    const { w, h } = propSize(key);
    const run = key === 'fence' ? 1 + Math.floor(rng() * 3) : 1;
    let placed = 0;
    for (let i = 0; i < run && cursor + w <= width; i += 1) {
      pieces.push({ key, x: cursor, w, h });
      cursor += w;
      placed += 1;
    }
    if (placed === 0) break;
    cursor += DECOR_SPACING_MIN + Math.floor(rng() * (DECOR_SPACING_MAX - DECOR_SPACING_MIN + 1));
  }
  if (pieces.length === 0) return [];
  const last = pieces[pieces.length - 1]!;
  const used = last.x + last.w;
  const offset = start + Math.floor((width - used) / 2);
  return pieces.map((p) => ({ ...p, x: p.x + offset }));
}

/**
 * The town street for a lane `widthNative` px wide at `level`: unlocked buildings in street
 * order (the camp first; the newest unlocks win when space is short), extra cottages on wide
 * lanes, decor in every gap. Pure: the same width and level always give the same street.
 */
export function layoutTown(input: {
  widthNative: number;
  level: number;
  /** Native px kept free on the left (the level chip). */
  leftReserve?: number;
}): TownLayout {
  const widthNative = Math.max(0, Math.floor(input.widthNative));
  const leftReserve = Math.max(0, Math.floor(input.leftReserve ?? 0));
  const start = leftReserve + 2;
  const end = Math.max(start, widthNative - 2);
  const usable = end - start;

  const unlocked = unlockedBuildings(input.level);
  // Fit priority: the camp, then the newest unlocks.
  const priority: TownBuildingKey[] = [
    ...unlocked.filter((k) => k === 'tent' || k === 'campfire'),
    ...unlocked.filter((k) => k !== 'tent' && k !== 'campfire').reverse(),
  ];
  const chosen = new Set<TownBuildingKey>();
  let used = MIN_BUILDING_GAP;
  for (const key of priority) {
    const need = propSize(key).w + MIN_BUILDING_GAP;
    if (used + need <= usable) {
      chosen.add(key);
      used += need;
    }
  }
  const street: TownBuildingKey[] = unlocked.filter((k) => chosen.has(k));

  // Wide lanes: repeat cottages (once unlocked) while there is room for them, spread through
  // the street (after every other building past the camp, the rest at the end). The village
  // grows with the level too: one extra cottage per two levels, at most MAX_EXTRA_COTTAGES.
  if (unlocked.includes('cottage')) {
    const cottageNeed = propSize('cottage').w + BUILDING_ROOM;
    const cap = Math.min(MAX_EXTRA_COTTAGES, Math.floor((input.level - 1) / 2));
    let wanted = street.reduce((sum, k) => sum + propSize(k).w + BUILDING_ROOM, 0);
    let extra = 0;
    while (wanted + cottageNeed <= usable && extra < cap) {
      wanted += cottageNeed;
      extra += 1;
    }
    if (extra > 0) {
      const camp = street.filter((k) => k === 'tent' || k === 'campfire');
      const rest = street.filter((k) => k !== 'tent' && k !== 'campfire');
      const spread: TownBuildingKey[] = [];
      rest.forEach((key, i) => {
        spread.push(key);
        if (i % 2 === 1 && extra > 0) {
          spread.push('cottage');
          extra -= 1;
        }
      });
      while (extra > 0) {
        spread.push('cottage');
        extra -= 1;
      }
      street.splice(0, street.length, ...camp, ...spread);
    }
  }

  const buildingsWidth = street.reduce((sum, k) => sum + propSize(k).w, 0);
  const hasCampPair = street[0] === 'tent' && street[1] === 'campfire';
  const flexibleGaps = street.length + 1 - (hasCampPair ? 1 : 0);
  const free = Math.max(0, usable - buildingsWidth - (hasCampPair ? CAMPFIRE_GAP : 0));
  const baseGap = Math.floor(free / Math.max(1, flexibleGaps));
  let remainder = free - baseGap * flexibleGaps;

  const props: TownProp[] = [];
  let cursor = start;
  let gapIndex = 0;
  const takeGap = (): number => {
    const g = baseGap + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    return g;
  };

  // The gap before the first building is half decor, half open ground for the walk-in.
  {
    const g = takeGap();
    props.push(...fillGap(cursor, g, 1000 + gapIndex * 7919 + g));
    cursor += g;
    gapIndex += 1;
  }
  street.forEach((key, i) => {
    const { w, h } = propSize(key);
    props.push({ key, x: cursor, w, h });
    cursor += w;
    const isCampGap = hasCampPair && i === 0;
    const g = isCampGap ? CAMPFIRE_GAP : takeGap();
    if (!isCampGap) props.push(...fillGap(cursor, g, 1000 + gapIndex * 7919 + g));
    cursor += g;
    gapIndex += 1;
  });

  const walkMinX = start + 10;
  const walkMaxX = Math.max(walkMinX, end - 10);
  const perches: TownPerch[] = [];
  for (const prop of props) {
    for (const perch of TOWN_PROP_ATLAS[prop.key].perches ?? []) {
      const x = prop.x + perch.x;
      if (x < walkMinX || x > walkMaxX) continue;
      perches.push({ x, elevation: prop.h - perch.y, prop: prop.key });
    }
  }

  return { widthNative, level: input.level, props, perches, walkMinX, walkMaxX };
}

// ---------------------------------------------------------------------------
// Wandering (town)
// ---------------------------------------------------------------------------

export type WanderStep =
  | { kind: 'walk'; toX: number }
  | { kind: 'hop'; toX: number; toElevation: number }
  | { kind: 'pause'; pose: 'idle' | 'sit'; ms: number };

export interface WanderPosition {
  x: number;
  elevation: number;
}

/** How far to the side of a perch a character starts its hop from, native px. */
export const HOP_APPROACH = 12;

/** Low perches the collapsed (80 px) lane can show with the prop still in frame. */
export const LOW_PERCH_PROPS: readonly TownPropKey[] = ['fence', 'well', 'bench'];
/** Rooftops (and the tower's ledges): only on the expanded lane, which has the sky for them. */
export const ROOFTOP_PERCH_PROPS: readonly TownPropKey[] = ['cottage', 'library', 'market_stall', 'mage_tower'];

/** The props whose perches a character may hop onto, by lane size. */
export function lanePerchProps(expanded: boolean): ReadonlySet<TownPropKey> {
  return new Set(expanded ? [...LOW_PERCH_PROPS, ...ROOFTOP_PERCH_PROPS] : LOW_PERCH_PROPS);
}

export interface WanderOptions {
  /** Highest perch (native px above the street) to hop onto. */
  maxElevation?: number;
  /** Only perches on these props (all of them when omitted). */
  perchProps?: ReadonlySet<TownPropKey>;
}

/** The perches a wander plan may use under `options`. */
export function reachablePerches(perches: readonly TownPerch[], options: WanderOptions = {}): TownPerch[] {
  const maxElevation = options.maxElevation ?? Number.POSITIVE_INFINITY;
  return perches.filter(
    (p) => p.elevation > 0 && p.elevation <= maxElevation && (!options.perchProps || options.perchProps.has(p.prop)),
  );
}

function between(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

/**
 * The next few things to do in town: from a perch, rest then hop back down; on the street, walk
 * somewhere, hop onto a perch and sit a while, or just pause (sit or idle).
 */
export function planWander(
  pos: WanderPosition,
  layout: Pick<TownLayout, 'perches' | 'walkMinX' | 'walkMaxX'>,
  rng: () => number,
  options: WanderOptions = {},
): WanderStep[] {
  const { walkMinX, walkMaxX } = layout;
  const clampX = (x: number) => Math.round(Math.min(walkMaxX, Math.max(walkMinX, x)));

  if (pos.elevation > 0) {
    const side = rng() < 0.5 ? -1 : 1;
    return [
      { kind: 'pause', pose: rng() < 0.6 ? 'sit' : 'idle', ms: Math.round(between(rng, 3000, 7000)) },
      { kind: 'hop', toX: clampX(pos.x + side * (HOP_APPROACH + 4)), toElevation: 0 },
      { kind: 'pause', pose: 'idle', ms: Math.round(between(rng, 800, 1800)) },
    ];
  }

  const perches = reachablePerches(layout.perches, options);
  const roll = rng();

  if (roll < 0.35 && perches.length > 0) {
    const perch = perches[Math.floor(rng() * perches.length)]!;
    const fromLeft = perch.x >= pos.x;
    const approach = clampX(perch.x + (fromLeft ? -HOP_APPROACH : HOP_APPROACH));
    const steps: WanderStep[] = [];
    if (Math.abs(approach - pos.x) > 1) steps.push({ kind: 'walk', toX: approach });
    steps.push({ kind: 'hop', toX: perch.x, toElevation: perch.elevation });
    return steps;
  }

  if (roll < 0.8) {
    let target = clampX(between(rng, walkMinX, walkMaxX));
    if (Math.abs(target - pos.x) < 24) {
      target = clampX(pos.x + (pos.x - walkMinX > walkMaxX - pos.x ? -48 : 48));
    }
    return [
      { kind: 'walk', toX: target },
      { kind: 'pause', pose: 'idle', ms: Math.round(between(rng, 1200, 3000)) },
    ];
  }

  return rng() < 0.6
    ? [{ kind: 'pause', pose: 'sit', ms: Math.round(between(rng, 4000, 9000)) }]
    : [{ kind: 'pause', pose: 'idle', ms: Math.round(between(rng, 2000, 4000)) }];
}

/**
 * Height above the street during a hop at `t` (0..1) from `fromElevation` to `toElevation`:
 * a straight line plus a parabola peaking `lift` px above the higher end.
 */
export function hopHeight(t: number, fromElevation: number, toElevation: number, lift = 6): number {
  const k = Math.min(1, Math.max(0, t));
  const bulge = lift + Math.abs(toElevation - fromElevation) / 2;
  return fromElevation + (toElevation - fromElevation) * k + 4 * k * (1 - k) * bulge;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** `1h 05m`, `12m`, `45s`. */
export function formatFocusDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }
  if (s >= 60) return `${Math.floor(s / 60)}m`;
  return `${s}s`;
}

/** "12m left", or how far past the estimate an enraged monster is. */
export function timeLeftLabel(monster: Pick<WaveMonster, 'maxHp' | 'damage' | 'enraged'>): string {
  if (monster.enraged) {
    const over = monster.damage - monster.maxHp;
    return over > 0 ? `ENRAGED · ${formatFocusDuration(over)} over` : 'ENRAGED · finish it';
  }
  return `${formatFocusDuration(monster.maxHp - monster.damage)} left`;
}
