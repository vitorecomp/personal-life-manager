/**
 * Pure helpers of the Guild screen: knight states and their lights, activity verbs for the bubbles,
 * which sheet / portrait draws a character, champion tool policies, and the forge's descriptors and
 * validation.
 */
import {
  FUI_TOKENS,
  KNIGHT_PLACEHOLDERS,
  VISITOR_PLACEHOLDERS,
} from '@hermes/ui';
import type {
  GuildGender,
  GuildKnight,
  GuildKnightState,
  GuildVisitor,
  KnightActivity,
  KnightArchetype,
  SkillPolicyMode,
} from './guildTypes';
import { normalizeGender, normalizeKnightArchetype } from './api';

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

export const STATE_META: Record<GuildKnightState, { label: string; color: string; area: string }> = {
  idle: { label: 'IDLE', color: FUI_TOKENS.inkMuted, area: 'Barracks' },
  queued: { label: 'QUEUED', color: FUI_TOKENS.accentAmber, area: 'Quest board' },
  working: { label: 'WORKING', color: FUI_TOKENS.accentPhosphor, area: 'War table' },
  waiting: { label: 'AWAITING YOU', color: FUI_TOKENS.accentOrange, area: 'Shrine' },
  failed: { label: 'FAILED', color: FUI_TOKENS.accentVermilion, area: 'Infirmary' },
};

export const CHAMPION_GOLD = FUI_TOKENS.astrolabeGold;

export function clampPct(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/** `m:ss` under an hour, `h:mm:ss` beyond. */
export function formatElapsed(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Seconds on the current run now, from the snapshot's `elapsed_s` and when it was fetched. */
export function liveElapsed(knight: Pick<GuildKnight, 'elapsed_s' | 'state'>, fetchedAt: number, now: number): number | null {
  if (knight.elapsed_s === null || knight.elapsed_s === undefined) return null;
  const ticking = knight.state === 'working' || knight.state === 'waiting';
  return knight.elapsed_s + (ticking ? Math.max(0, Math.floor((now - fetchedAt) / 1000)) : 0);
}

export const ACTIVITY_FRESH_MS = 3 * 60_000;

/** The short phrase in a working knight's bubble. */
export function activityVerb(knight: Pick<GuildKnight, 'id' | 'current_run'>, activity: KnightActivity | undefined, now: number): string {
  if (!activity || activity.agent_id !== knight.id) return 'Working…';
  if (knight.current_run?.id && activity.run_id && activity.run_id !== knight.current_run.id) return 'Working…';
  if (now - activity.receivedAt > ACTIVITY_FRESH_MS) return 'Working…';
  switch (activity.kind) {
    case 'tool_started':
      return activity.verb?.trim() || 'Working…';
    case 'tool_completed':
      return 'Thinking…';
    case 'message':
      return 'Writing…';
    case 'approval_requested':
      return 'Needs approval';
    case 'clarify_requested':
      return 'Has a question';
    case 'steered':
      return 'Changing course…';
    default:
      return activity.verb?.trim() || 'Working…';
  }
}

// ---------------------------------------------------------------------------
// Looks
// ---------------------------------------------------------------------------

export interface CharacterLook {
  sheetUrl: string;
  portraitUrl: string;
  /** Crest colour to tint the sheet / portrait with (code-drawn knights), null otherwise. */
  crest: string | null;
  /** The code-drawn placeholder to draw instead when a gallery sheet / portrait fails to load. */
  fallback?: CharacterLook;
}

export function validHex(raw: string | null | undefined, fallback = '#F87C18'): string {
  const v = String(raw ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
}

export function placeholderLook(archetype: KnightArchetype | string, gender: GuildGender | string, crest: string): CharacterLook {
  const p = KNIGHT_PLACEHOLDERS[normalizeKnightArchetype(archetype)][normalizeGender(gender)];
  return { sheetUrl: p.sheetUrl, portraitUrl: p.portraitUrl, crest: validHex(crest) };
}

/**
 * A knight's assigned gallery look when it has one, else its placeholder. Only code-drawn art
 * (placeholders, built-in gallery entries) carries crest greys, so only that is crest-tinted.
 */
export function knightLook(
  k: Pick<GuildKnight, 'archetype' | 'gender' | 'crest_color' | 'sprite_url' | 'portrait_url'> & { look_builtin?: boolean | null },
): CharacterLook {
  const base = placeholderLook(k.archetype, k.gender, k.crest_color);
  if (!k.sprite_url && !k.portrait_url) return base;
  return {
    sheetUrl: k.sprite_url || base.sheetUrl,
    portraitUrl: k.portrait_url || base.portraitUrl,
    crest: k.look_builtin ? base.crest : null,
    fallback: base,
  };
}

export function visitorLook(v: Pick<GuildVisitor, 'look' | 'gender'> & { sprite_url?: string | null; portrait_url?: string | null }): CharacterLook {
  const looks = VISITOR_PLACEHOLDERS[v.look] ?? VISITOR_PLACEHOLDERS.traveler;
  const p = looks[normalizeGender(v.gender)];
  const base: CharacterLook = { sheetUrl: p.sheetUrl, portraitUrl: p.portraitUrl, crest: null };
  if (!v.sprite_url && !v.portrait_url) return base;
  return { sheetUrl: v.sprite_url || base.sheetUrl, portraitUrl: v.portrait_url || base.portraitUrl, crest: null, fallback: base };
}

const DEFAULT_BANNER_CRESTS = ['#d94a4a', '#3d7bd9', '#3fa36b', '#8a4fc9'];

/** Banner colours: champions' crests first, then the other knights', then a default heraldry. */
export function bannerCrests(knights: ReadonlyArray<Pick<GuildKnight, 'crest_color' | 'is_champion'>>): string[] {
  const ordered = [...knights.filter((k) => k.is_champion), ...knights.filter((k) => !k.is_champion)];
  const crests = Array.from(new Set(ordered.map((k) => validHex(k.crest_color, '')).filter(Boolean)));
  return crests.length > 0 ? crests : DEFAULT_BANNER_CRESTS;
}

export const MASKED_TEXT = '•••• ••••';

export function visitorTitle(v: Pick<GuildVisitor, 'title' | 'source'>, masked: boolean): string {
  if (masked) return MASKED_TEXT;
  return v.title?.trim() || `${(v.source || 'visitor').toUpperCase()} SESSION`;
}

// ---------------------------------------------------------------------------
// Tools policy (champions: per domain, keys `<domain>.*`)
// ---------------------------------------------------------------------------

export const GUILD_DOMAINS = ['dashboards', 'todos', 'routines', 'goals', 'courses', 'finance', 'servers'] as const;
export type GuildDomain = (typeof GUILD_DOMAINS)[number];
export type DomainMode = SkillPolicyMode | 'NONE';

const DOMAIN_ALIASES: Record<GuildDomain, string[]> = {
  dashboards: ['dashboards'],
  todos: ['todos', 'tasks'],
  routines: ['routines'],
  goals: ['goals'],
  courses: ['courses', 'youtube'],
  finance: ['finance', 'portfolio'],
  servers: ['servers'],
};

function normalizeMode(raw: unknown): DomainMode {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'READ') return 'READ';
  if (upper === 'APPROVE' || upper === 'REQUIRE_APPROVAL') return 'APPROVE';
  if (upper === 'AUTO' || upper === 'IMMEDIATE_UNDO') return 'AUTO';
  return 'NONE';
}

function domainKeys(domain: GuildDomain): string[] {
  return DOMAIN_ALIASES[domain].flatMap((d) => [`${d}.*`, `${d}_*`, d]);
}

/** The mode a policy gives a domain (`*` applies when nothing more specific does). */
export function domainPolicyMode(policy: Record<string, unknown> | null | undefined, domain: GuildDomain): DomainMode {
  if (!policy || typeof policy !== 'object') return 'NONE';
  for (const key of domainKeys(domain)) {
    if (key in policy) return normalizeMode(policy[key]);
  }
  return '*' in policy ? normalizeMode(policy['*']) : 'NONE';
}

/** Sets one domain (as `<domain>.*`), dropping its legacy aliases; NONE removes the domain. */
export function setDomainPolicy(policy: Record<string, unknown>, domain: GuildDomain, mode: DomainMode): Record<string, SkillPolicyMode> {
  const next: Record<string, SkillPolicyMode> = {};
  const wildcard = '*' in policy ? normalizeMode(policy['*']) : 'NONE';
  for (const [key, value] of Object.entries(policy)) {
    if (key === '*') continue;
    const m = normalizeMode(value);
    if (m !== 'NONE') next[key] = m;
  }
  // Expand a wildcard into explicit domains so changing one keeps the others.
  if (wildcard !== 'NONE') {
    for (const d of GUILD_DOMAINS) {
      if (!domainKeys(d).some((k) => k in next)) next[`${d}.*`] = wildcard;
    }
  }
  const prefixes = DOMAIN_ALIASES[domain];
  for (const key of Object.keys(next)) {
    if (prefixes.some((p) => key === p || key.startsWith(`${p}.`) || key.startsWith(`${p}_`))) delete next[key];
  }
  if (mode !== 'NONE') next[`${domain}.*`] = mode;
  return next;
}

export function defaultChampionPolicy(): Record<string, SkillPolicyMode> {
  return {
    'dashboards.*': 'READ',
    'todos.*': 'APPROVE',
    'routines.*': 'READ',
    'goals.*': 'READ',
    'courses.*': 'READ',
    'finance.*': 'READ',
    'servers.*': 'READ',
  };
}

// ---------------------------------------------------------------------------
// Forge descriptors and validation
// ---------------------------------------------------------------------------

export interface ArchetypeDescriptor {
  archetype: KnightArchetype;
  label: string;
  roleTitle: string;
  defaultCrest: string;
  defaultOath: string;
}

export const ARCHETYPE_DESCRIPTORS: readonly ArchetypeDescriptor[] = [
  {
    archetype: 'paladin',
    label: 'Paladin',
    roleTitle: 'Chief of staff',
    defaultCrest: '#d94a4a',
    defaultOath: 'Each morning on {{today}}, synthesise a pulse across Todos, Routines and the active goals ({{active_goals}}).',
  },
  {
    archetype: 'vanguard',
    label: 'Vanguard',
    roleTitle: 'Watchman',
    defaultCrest: '#3fa36b',
    defaultOath: 'Watch the portfolio drift and price alerts for {{portfolio_summary}} and report only what needs action.',
  },
  {
    archetype: 'lore_warden',
    label: 'Lore-Warden',
    roleTitle: 'Curator',
    defaultCrest: '#8a4fc9',
    defaultOath: 'Link new notes in the vault to the active courses and goals ({{active_goals}}); keep the second brain tidy.',
  },
  {
    archetype: 'inquisitor',
    label: 'Inquisitor',
    roleTitle: 'Prioritiser',
    defaultCrest: '#d96aa0',
    defaultOath: 'Audit the todo backlog and challenge tasks that do not serve {{active_goals}}. Due today: {{due_tasks}}.',
  },
  {
    archetype: 'artificer',
    label: 'Artificer',
    roleTitle: 'Specialist',
    defaultCrest: '#e07a2a',
    defaultOath: 'Keep the infrastructure, servers and automations healthy; fix what is broken and say what you changed.',
  },
];

export const CREST_PALETTE = ['#d94a4a', '#3d7bd9', '#3fa36b', '#c48a2a', '#8a4fc9', '#2aa3a3', '#d96aa0', '#e07a2a'] as const;

export const SOUL_TEMPLATE_VARIABLES = [
  { token: '{{today}}', description: 'Current ISO date' },
  { token: '{{active_goals}}', description: 'Active yearly goals and OKRs' },
  { token: '{{portfolio_summary}}', description: 'Portfolio allocation snapshot' },
  { token: '{{due_tasks}}', description: 'Due and overdue tasks' },
  { token: '{{due_reviews}}', description: 'Spaced reviews due' },
] as const;

export const DOMAIN_EVENT_TRIGGERS = [
  { event: 'YoutubeCrawlerSynced', description: 'The YouTube crawlers synced new videos' },
  { event: 'PortfolioPriceAlert', description: 'An asset crossed an alert threshold' },
  { event: 'GoalPaceAtRisk', description: 'A goal fell behind its pace' },
] as const;

export function slugifyAgentName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'knight'
  );
}

export function insertSoulTemplateVariable(current: string, token: string): string {
  const sep = current.length === 0 || /\s$/.test(current) ? '' : ' ';
  return `${current}${sep}${token}`;
}

export function formatUsdFromCents(cents: number): string {
  return `$${(Math.max(0, Number(cents) || 0) / 100).toFixed(2)}`;
}

export interface ForgeInput {
  name: string;
  systemPrompt: string;
  crestColor: string;
  monthlyBudgetUsd: number;
  dailyTokens: number;
  cron?: string;
}

export function validateForgeInput(input: ForgeInput): string[] {
  const errors: string[] = [];
  if (!input.name.trim()) errors.push('Name is required.');
  if (!input.systemPrompt.trim()) errors.push('SOUL instructions are required.');
  if (!/^#[0-9a-fA-F]{6}$/.test(input.crestColor.trim())) errors.push('Crest colour must be a 6-digit hex (#d94a4a).');
  if (!Number.isFinite(input.monthlyBudgetUsd) || input.monthlyBudgetUsd < 0) errors.push('Budget must be 0 or more.');
  if (!Number.isFinite(input.dailyTokens) || input.dailyTokens < 1000) errors.push('Daily tokens must be at least 1,000.');
  if (input.cron && input.cron.trim() && input.cron.trim().split(/\s+/).length !== 5) {
    errors.push('Cron needs 5 fields (minute hour day month weekday).');
  }
  return errors;
}

/** The list with the item at `from` moved to index `to` (clamped). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item!);
  return next;
}
