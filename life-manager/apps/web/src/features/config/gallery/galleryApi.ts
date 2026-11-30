/**
 * REST bindings of the character gallery (`/api/gallery/*`, intelligence service): knight and visitor
 * looks (portrait + 288×384 sheet), their review status, generation jobs and credits. The browser
 * only ever talks to these app routes: generation, pixelation and the image model stay server-side.
 *
 * Responses are normalized defensively (the wire shape follows the shared contract), so the panel
 * and the forge read one stable `GalleryAsset` / `GalleryJob` / `GalleryCredits` shape.
 */
import { queryOptions } from '@tanstack/react-query';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  unwrapList,
} from '../../../shared/api/http';
import {
  GALLERY_CREDITS_QUERY_KEY,
  GALLERY_JOBS_QUERY_KEY,
  GALLERY_QUERY_KEY,
} from '../../../shared/api/useEventStream';

export { GALLERY_CREDITS_QUERY_KEY, GALLERY_JOBS_QUERY_KEY, GALLERY_QUERY_KEY };

export type GalleryKind = 'knight' | 'visitor';
export type GalleryStatus = 'pending' | 'approved' | 'rejected' | 'retired';
export type GalleryGender = 'male' | 'female';
export type GalleryJobGender = GalleryGender | 'mixed';
export type GalleryJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
/** The AI-generated poses (idle comes from the base, slump is derived from kneel). */
export type GalleryPose = 'walk_se' | 'walk_ne' | 'work' | 'kneel' | 'sleep' | 'victory';
/** What `POST /api/gallery/{id}/poses/{target}/regenerate` redraws: a pose or the portrait bust. */
export type GalleryRegenTarget = GalleryPose | 'portrait';

export const GALLERY_KINDS: readonly GalleryKind[] = ['knight', 'visitor'];
export const GALLERY_STATUSES: readonly GalleryStatus[] = ['pending', 'approved', 'rejected', 'retired'];
export const GALLERY_POSES: readonly GalleryPose[] = ['walk_se', 'walk_ne', 'work', 'kneel', 'sleep', 'victory'];

/** Server-side pixelation knobs (the same as the monster wizard's): palette, outline, background cut. */
export interface PixelationParams {
  colors: number;
  outline: boolean;
  /** Background removal tolerance. */
  tolerance: number;
  /** Pixels eroded off the cut-out edge. */
  erode: number;
}

export const DEFAULT_PIXELATION: PixelationParams = { colors: 16, outline: false, tolerance: 48, erode: 0 };
export const PIXELATION_LIMITS = {
  colors: { min: 4, max: 24 },
  tolerance: { min: 0, max: 160 },
  erode: { min: 0, max: 2 },
} as const;

export interface GalleryUser {
  id: string;
  name: string;
  slug?: string | null;
}

export interface GalleryAsset {
  id: string;
  kind: GalleryKind;
  name: string;
  key?: string | null;
  status: GalleryStatus;
  built_in: boolean;
  /** Code-drawn art (the seeded placeholders, `origin: placeholder`), not an AI generation. */
  placeholder: boolean;
  /** A gallery job is still drawing it: no review or delete yet. */
  generating: boolean;
  job_id: string | null;
  archetype: string | null;
  look: string | null;
  gender: GalleryGender | null;
  style_notes: string | null;
  tags: string[];
  sheet_url: string | null;
  portrait_url: string | null;
  pose_allowance: number;
  pose_generations_used: number;
  poses_left: number;
  used_by: GalleryUser[];
  pixelation: PixelationParams | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface GallerySource {
  role: string;
  url: string;
  created_at?: string | null;
}

export interface GalleryAssetDetail extends GalleryAsset {
  sources: GallerySource[];
}

export interface GalleryJobParams {
  kind: GalleryKind;
  archetype?: string | null;
  look?: string | null;
  gender: GalleryJobGender;
  style_notes?: string | null;
  assign_to_agent_id?: string | null;
  /** Pose regenerations queue a job for one pose of an existing asset. */
  pose?: string | null;
}

export interface GalleryJobProgress {
  step: string;
  done: number;
  total: number;
}

export interface GalleryJob {
  id: string;
  params: GalleryJobParams;
  status: GalleryJobStatus;
  progress: GalleryJobProgress | null;
  asset_id: string | null;
  error: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface GalleryCreditEntry {
  id: string;
  delta: number;
  /** `added`, `job_reserved`, `job_refund`, `pose_extension`, `pose_refund`. */
  reason: string;
  note: string | null;
  balance_after: number | null;
  asset_id: string | null;
  job_id: string | null;
  at: string | null;
}

export interface GalleryCredits {
  balance: number;
  log: GalleryCreditEntry[];
  poses_per_credit: number;
  /** `NANOBANANA_API` is set (otherwise jobs can't be queued). */
  generator_configured: boolean;
  /** `NANOBANANA_DAILY_LIMIT` (image generations per UTC day) and what is left of it today. */
  daily_limit: number | null;
  generations_left_today: number | null;
}

export interface CreateGalleryJobsBody {
  count: number;
  kind: GalleryKind;
  archetype?: string;
  look?: string;
  gender: GalleryJobGender;
  style_notes?: string;
  assign_to_agent_id?: string;
}

export interface RepixelatePreview {
  sheet_url: string | null;
  portrait_url: string | null;
  /** Poses that could not be pixelated with these settings (the base stands in). */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

type Raw = Record<string, unknown>;

const enc = encodeURIComponent;

function obj(raw: unknown): Raw {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Raw) : {};
}

function str(raw: unknown): string | null {
  if (typeof raw === 'string') return raw.trim() ? raw : null;
  if (typeof raw === 'number') return String(raw);
  return null;
}

function num(raw: unknown, fallback: number): number {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

function oneOf<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  const v = String(raw ?? '').toLowerCase();
  return (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

function genderOf(raw: unknown): GalleryGender | null {
  const v = String(raw ?? '').toLowerCase();
  return v === 'male' || v === 'female' ? v : null;
}

export function normalizePixelation(raw: unknown): PixelationParams | null {
  const p = obj(raw);
  if (Object.keys(p).length === 0) return null;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));
  return {
    colors: clamp(num(p.colors ?? p.palette_size, DEFAULT_PIXELATION.colors), PIXELATION_LIMITS.colors.min, PIXELATION_LIMITS.colors.max),
    outline: typeof p.outline === 'boolean' ? p.outline : DEFAULT_PIXELATION.outline,
    tolerance: clamp(
      num(p.tolerance ?? p.bg_tolerance ?? p.background_tolerance, DEFAULT_PIXELATION.tolerance),
      PIXELATION_LIMITS.tolerance.min,
      PIXELATION_LIMITS.tolerance.max,
    ),
    erode: clamp(num(p.erode, DEFAULT_PIXELATION.erode), PIXELATION_LIMITS.erode.min, PIXELATION_LIMITS.erode.max),
  };
}

function normalizeUsers(raw: unknown): GalleryUser[] {
  if (!Array.isArray(raw)) return [];
  const out: GalleryUser[] = [];
  for (const u of raw) {
    if (typeof u === 'string') {
      out.push({ id: u, name: u });
      continue;
    }
    const o = obj(u);
    const id = str(o.id ?? o.agent_id);
    if (!id) continue;
    out.push({ id, name: str(o.name) ?? str(o.slug) ?? id, slug: str(o.slug) });
  }
  return out;
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean);
  if (typeof raw === 'string') return parseTags(raw);
  return [];
}

/** Same-path art changes on re-pixelation / pose regeneration: version the URL so the browser refetches. */
function versioned(url: string | null, updatedAt: string | null): string | null {
  if (!url || !updatedAt || url.includes('?') || url.startsWith('data:')) return url;
  return `${url}?v=${enc(updatedAt)}`;
}

export function normalizeGalleryAsset(raw: unknown): GalleryAsset {
  const a = obj(raw);
  const meta = obj(a.meta);
  const id = String(a.id ?? '');
  const allowance = num(a.pose_allowance ?? meta.pose_allowance, 16);
  const used = num(a.pose_generations_used ?? meta.pose_generations_used, 0);
  const builtIn = a.built_in === true || a.builtin === true;
  return {
    id,
    kind: oneOf(a.kind, GALLERY_KINDS, 'knight'),
    name: str(a.name) ?? 'Unnamed',
    key: str(a.key),
    status: oneOf(a.status ?? a.review_status, GALLERY_STATUSES, 'pending'),
    built_in: builtIn,
    placeholder: a.placeholder === true || a.origin === 'placeholder' || (builtIn && a.placeholder !== false && a.origin !== 'ai'),
    generating: a.generating === true,
    job_id: str(a.job_id),
    archetype: str(a.archetype ?? meta.archetype),
    look: str(a.look ?? meta.look),
    gender: genderOf(a.gender ?? meta.gender),
    style_notes: str(a.style_notes ?? meta.style_notes),
    tags: normalizeTags(a.tags ?? meta.tags),
    sheet_url: versioned(str(a.sheet_url) ?? (id ? `/api/game/assets/${enc(id)}/sheet.png` : null), str(a.updated_at)),
    portrait_url: versioned(str(a.portrait_url) ?? (id ? `/api/gallery/${enc(id)}/portrait.png` : null), str(a.updated_at)),
    pose_allowance: allowance,
    pose_generations_used: used,
    poses_left: Math.max(0, num(a.poses_left, allowance - used)),
    used_by: normalizeUsers(a.used_by ?? a.assigned_to ?? a.used_by_agents),
    pixelation: normalizePixelation(meta.pixelation ?? meta.pixelate ?? meta.params ?? a.pixelation),
    created_at: str(a.created_at),
    updated_at: str(a.updated_at),
  };
}

export function sourceUrl(assetId: string, role: string): string {
  return `/api/gallery/${enc(assetId)}/sources/${enc(role)}.png`;
}

function normalizeDetail(raw: unknown): GalleryAssetDetail {
  const o = obj(raw);
  const inner = o.asset && typeof o.asset === 'object' ? o.asset : raw;
  const asset = normalizeGalleryAsset(inner);
  const rawSources = Array.isArray(o.sources) ? o.sources : Array.isArray(obj(inner).sources) ? (obj(inner).sources as unknown[]) : [];
  const sources: GallerySource[] = [];
  for (const s of rawSources) {
    const so = typeof s === 'string' ? { role: s } : obj(s);
    const role = str(so.role);
    if (!role) continue;
    sources.push({ role, url: str(so.url) ?? sourceUrl(asset.id, role), created_at: str(so.created_at) });
  }
  return { ...asset, sources };
}

export function normalizeGalleryJob(raw: unknown): GalleryJob {
  const j = obj(raw);
  const p = obj(j.params);
  const prog = obj(j.progress);
  const total = num(prog.total, 0);
  return {
    id: String(j.id ?? j.job_id ?? ''),
    params: {
      kind: oneOf(p.kind ?? j.kind, GALLERY_KINDS, 'knight'),
      archetype: str(p.archetype),
      look: str(p.look),
      gender: oneOf(p.gender, ['male', 'female', 'mixed'] as const, 'mixed'),
      style_notes: str(p.style_notes),
      assign_to_agent_id: str(p.assign_to_agent_id),
      pose: str(p.pose),
    },
    status: oneOf(j.status, ['queued', 'running', 'done', 'failed', 'cancelled'] as const, 'queued'),
    progress: Object.keys(prog).length > 0 ? { step: str(prog.step) ?? '', done: num(prog.done, 0), total } : null,
    asset_id: str(j.asset_id),
    error: str(j.error),
    created_at: str(j.created_at),
    updated_at: str(j.updated_at),
  };
}

export function normalizeGalleryCredits(raw: unknown): GalleryCredits {
  const o = obj(raw);
  const inner = obj(o.credits);
  const balance = num(o.balance ?? inner.balance ?? (typeof o.credits === 'number' ? o.credits : undefined), 0);
  const rawLog = Array.isArray(o.log) ? o.log : Array.isArray(o.entries) ? o.entries : Array.isArray(inner.log) ? inner.log : [];
  const log = (rawLog as unknown[]).map((e, i) => {
    const r = obj(e);
    return {
      id: String(r.id ?? `${i}`),
      delta: num(r.delta, 0),
      reason: str(r.reason) ?? '',
      note: str(r.note),
      balance_after: typeof r.balance_after === 'number' ? r.balance_after : null,
      asset_id: str(r.asset_id),
      job_id: str(r.job_id),
      at: str(r.at ?? r.created_at),
    };
  });
  return {
    balance,
    log,
    poses_per_credit: num(o.poses_per_credit, 16),
    generator_configured: o.generator_configured !== false,
    daily_limit: typeof o.daily_limit === 'number' ? o.daily_limit : null,
    generations_left_today: typeof o.generations_left_today === 'number' ? o.generations_left_today : null,
  };
}

/** Data URL for a bare base64 PNG, the string itself for URLs / data URLs. */
function imageRef(raw: unknown): string | null {
  const s = str(raw);
  if (!s) return null;
  if (s.startsWith('data:') || s.startsWith('/') || s.startsWith('blob:')) return s;
  return `data:image/png;base64,${s}`;
}

export function normalizeRepixelatePreview(raw: unknown): RepixelatePreview {
  const o = obj(raw);
  const p = Object.keys(obj(o.preview)).length > 0 ? obj(o.preview) : o;
  const pick = (key: 'sheet' | 'portrait') =>
    imageRef(p[`${key}_url`] ?? p[`${key}_data_url`] ?? p[`${key}_png_base64`] ?? p[`${key}_png`] ?? p[`${key}_base64`] ?? p[key]);
  const warnings = Array.isArray(o.warnings) ? o.warnings.map(String) : [];
  return { sheet_url: pick('sheet'), portrait_url: pick('portrait'), warnings };
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface GalleryListFilter {
  kind?: GalleryKind | null;
  status?: GalleryStatus | null;
}

export function galleryListKey(filter: GalleryListFilter = {}) {
  return [...GALLERY_QUERY_KEY, 'list', filter.kind ?? 'all', filter.status ?? 'all'] as const;
}

export function galleryDetailKey(id: string) {
  return [...GALLERY_QUERY_KEY, 'detail', id] as const;
}

export async function listGallery(filter: GalleryListFilter = {}): Promise<GalleryAsset[]> {
  const search = new URLSearchParams();
  if (filter.kind) search.set('kind', filter.kind);
  if (filter.status) search.set('status', filter.status);
  const qs = search.toString();
  const res = await apiGet<unknown>(qs ? `/api/gallery?${qs}` : '/api/gallery');
  return unwrapList(res, ['assets', 'characters']).map(normalizeGalleryAsset).filter((a) => a.id);
}

export function galleryListQuery(filter: GalleryListFilter = {}) {
  return queryOptions({ queryKey: galleryListKey(filter), queryFn: () => listGallery(filter) });
}

export async function getGalleryAsset(id: string): Promise<GalleryAssetDetail> {
  return normalizeDetail(await apiGet<unknown>(`/api/gallery/${enc(id)}`));
}

export async function updateGalleryAsset(id: string, patch: { name?: string; tags?: string[] }): Promise<GalleryAsset> {
  return normalizeGalleryAsset(await apiPatch<unknown>(`/api/gallery/${enc(id)}`, patch));
}

export type GalleryReviewAction = 'approve' | 'reject' | 'retire';

export async function reviewGalleryAsset(id: string, action: GalleryReviewAction): Promise<GalleryAsset> {
  return normalizeGalleryAsset(await apiPost<unknown>(`/api/gallery/${enc(id)}/${action}`, {}));
}

export function deleteGalleryAsset(id: string): Promise<unknown> {
  return apiDelete(`/api/gallery/${enc(id)}`);
}

/** Redraws one image with the image model and re-pixelates (synchronous: answers with the asset). */
export function regenerateGalleryPose(id: string, pose: GalleryRegenTarget, notes?: string): Promise<unknown> {
  return apiPost(`/api/gallery/${enc(id)}/poses/${enc(pose)}/regenerate`, notes?.trim() ? { notes: notes.trim() } : {});
}

export async function repixelateGalleryAsset(id: string, params: PixelationParams, dryRun: boolean): Promise<RepixelatePreview> {
  return normalizeRepixelatePreview(await apiPost<unknown>(`/api/gallery/${enc(id)}/repixelate`, { params, dry_run: dryRun }));
}

export async function getGalleryCredits(): Promise<GalleryCredits> {
  return normalizeGalleryCredits(await apiGet<unknown>('/api/gallery/credits'));
}

export const galleryCreditsQuery = queryOptions({ queryKey: GALLERY_CREDITS_QUERY_KEY, queryFn: getGalleryCredits });

export async function addGalleryCredits(add: number): Promise<GalleryCredits> {
  return normalizeGalleryCredits(await apiPost<unknown>('/api/gallery/credits', { add }));
}

export async function listGalleryJobs(): Promise<GalleryJob[]> {
  return unwrapList(await apiGet<unknown>('/api/gallery/jobs'), ['jobs']).map(normalizeGalleryJob).filter((j) => j.id);
}

export async function createGalleryJobs(body: CreateGalleryJobsBody): Promise<GalleryJob[]> {
  const res = await apiPost<unknown>('/api/gallery/jobs', body);
  if (res && typeof res === 'object' && !Array.isArray(res) && 'id' in (res as Raw)) return [normalizeGalleryJob(res)];
  return unwrapList(res, ['jobs']).map(normalizeGalleryJob);
}

export function cancelGalleryJob(id: string): Promise<unknown> {
  return apiDelete(`/api/gallery/jobs/${enc(id)}`);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

function bodyMessage(body: unknown): string | null {
  const b = obj(body);
  for (const key of ['message', 'detail', 'error']) {
    const v = b[key];
    if (typeof v === 'string' && v.trim() && !/^[a-z_]+$/.test(v.trim())) return v.trim();
  }
  return null;
}

/** What to tell the user about a refused gallery call (credits short, limits, not configured). */
export function galleryErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const msg = bodyMessage(err.body);
    const code = String(obj(err.body).error ?? '');
    if (err.status === 402 || code === 'insufficient_credits') {
      return `Not enough credits${msg ? ` (${msg})` : ''}. Add characters in the credits panel first.`;
    }
    if (err.status === 409) return msg ?? 'Refused: the gallery is busy with this character.';
    if (err.status === 429) return `Daily generation limit reached${msg ? `: ${msg}` : ''}. Try again tomorrow.`;
    if (err.status === 503) {
      return code === 'not_configured' || !msg ? 'Image generation is not configured: set NANOBANANA_API in .env' : msg;
    }
    return msg ?? err.message ?? `HTTP ${err.status}`;
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Request failed';
}

export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const t = part.trim().replace(/^#/, '');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}
