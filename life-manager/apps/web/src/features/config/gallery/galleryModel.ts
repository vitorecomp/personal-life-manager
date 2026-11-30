/** Pure helpers of the character gallery (labels, filters, costs, progress); no React. */
import { GUILD_KNIGHT_ARCHETYPES, VISITOR_LOOKS } from '@hermes/ui';
import type {
  GalleryAsset,
  GalleryGender,
  GalleryJob,
  GalleryKind,
  GalleryPose,
  GalleryStatus,
} from './galleryApi';

export const KNIGHT_ARCHETYPE_OPTIONS: readonly string[] = GUILD_KNIGHT_ARCHETYPES;
export const VISITOR_LOOK_OPTIONS: readonly string[] = VISITOR_LOOKS;

/** `lore_warden` → `LORE WARDEN`. */
export function variantLabel(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/[_:-]+/g, ' ')
    .trim()
    .toUpperCase();
}

/** The archetype (knights) or look (visitors) of an asset. */
export function assetVariant(asset: Pick<GalleryAsset, 'kind' | 'archetype' | 'look'>): string | null {
  return asset.kind === 'visitor' ? asset.look : asset.archetype;
}

export function variantOptions(kind: GalleryKind | 'all'): readonly string[] {
  if (kind === 'knight') return KNIGHT_ARCHETYPE_OPTIONS;
  if (kind === 'visitor') return VISITOR_LOOK_OPTIONS;
  return [...KNIGHT_ARCHETYPE_OPTIONS, ...VISITOR_LOOK_OPTIONS];
}

export interface GalleryFilter {
  kind: GalleryKind | 'all';
  status: GalleryStatus | 'all';
  variant: string | 'all';
  gender: GalleryGender | 'all';
}

export const DEFAULT_GALLERY_FILTER: GalleryFilter = { kind: 'all', status: 'all', variant: 'all', gender: 'all' };

const STATUS_ORDER: Record<GalleryStatus, number> = { pending: 0, approved: 1, rejected: 2, retired: 3 };

/** Client-side part of the filter (variant, gender; kind/status too, in case the server ignores them), sorted for review. */
export function filterGallery(assets: readonly GalleryAsset[], filter: GalleryFilter): GalleryAsset[] {
  return assets
    .filter((a) => filter.kind === 'all' || a.kind === filter.kind)
    .filter((a) => filter.status === 'all' || a.status === filter.status)
    .filter((a) => filter.variant === 'all' || assetVariant(a) === filter.variant)
    .filter((a) => filter.gender === 'all' || a.gender === filter.gender)
    .sort((a, b) => {
      const s = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      if (s !== 0) return s;
      if (a.built_in !== b.built_in) return a.built_in ? 1 : -1;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    });
}

export const GENERATE_MAX_COUNT = 20;
export const STYLE_NOTES_MAX = 500;
export const CREDITS_ADD_MAX = 1000;

/** 1 credit = 1 character (with its 16 pose generations). */
export function creditCost(count: number): number {
  return Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
}

export function generateProblem(count: number, balance: number | null): string | null {
  if (!Number.isInteger(count) || count < 1) return 'Generate at least one character.';
  if (count > GENERATE_MAX_COUNT) return `At most ${GENERATE_MAX_COUNT} characters per batch.`;
  if (balance !== null && creditCost(count) > balance) {
    return `Not enough credits: ${creditCost(count)} needed, ${balance} left. Add characters first.`;
  }
  return null;
}

export const POSE_ROWS: ReadonlyArray<{ animation: string; label: string; pose: GalleryPose | null; note?: string }> = [
  { animation: 'idle', label: 'IDLE', pose: null, note: 'from the base' },
  { animation: 'walk_se', label: 'WALK SE', pose: 'walk_se' },
  { animation: 'walk_ne', label: 'WALK NE', pose: 'walk_ne' },
  { animation: 'work', label: 'WORK', pose: 'work' },
  { animation: 'kneel', label: 'KNEEL', pose: 'kneel' },
  { animation: 'sleep', label: 'SLEEP', pose: 'sleep' },
  { animation: 'slump', label: 'SLUMP', pose: null, note: 'from kneel' },
  { animation: 'victory', label: 'VICTORY', pose: 'victory' },
];

/** AI art has raw sources to regenerate and re-pixelate; the code-drawn built-ins don't. */
export function isAiAsset(asset: Pick<GalleryAsset, 'built_in' | 'placeholder'>): boolean {
  return !asset.placeholder && !asset.built_in;
}

export function canDelete(asset: Pick<GalleryAsset, 'built_in' | 'used_by' | 'generating'>): boolean {
  return !asset.built_in && !asset.generating && asset.used_by.length === 0;
}

const CREDIT_REASONS: Record<string, string> = {
  added: 'Characters added',
  job_reserved: 'Character queued',
  job_refund: 'Refund: character failed or cancelled',
  pose_extension: 'Pose regeneration: +16 poses',
  pose_refund: 'Refund: pose regeneration failed',
};

export function creditReasonLabel(reason: string): string {
  return CREDIT_REASONS[reason] ?? (variantLabel(reason).toLowerCase() || '—');
}

export function reviewActions(status: GalleryStatus): Array<'approve' | 'reject' | 'retire'> {
  switch (status) {
    case 'pending':
      return ['approve', 'reject'];
    case 'approved':
      return ['retire'];
    case 'rejected':
      return ['approve'];
    case 'retired':
      return ['approve'];
  }
}

export function isActiveJob(job: Pick<GalleryJob, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running';
}

/** 0..100 for the progress bar. */
export function jobPercent(job: Pick<GalleryJob, 'status' | 'progress'>): number {
  if (job.status === 'done') return 100;
  const p = job.progress;
  if (!p || p.total <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, p.done / p.total)) * 100);
}

/** `KNIGHT · PALADIN · FEMALE` (+ the pose for a regeneration). */
export function jobTitle(job: Pick<GalleryJob, 'params'>): string {
  const p = job.params;
  const variant = p.kind === 'visitor' ? p.look : p.archetype;
  const parts = [p.kind.toUpperCase(), variant ? variantLabel(variant) : 'ANY', p.gender.toUpperCase()];
  if (p.pose) parts.push(`POSE ${variantLabel(p.pose)}`);
  return parts.join(' · ');
}

export function jobStepLabel(job: Pick<GalleryJob, 'status' | 'progress' | 'error'>): string {
  if (job.status === 'failed') return job.error ? `FAILED: ${job.error}` : 'FAILED (credit refunded)';
  if (job.status === 'cancelled') return 'CANCELLED (credit refunded)';
  if (job.status === 'done') return 'DONE: waiting for review';
  if (job.status === 'queued') return job.progress?.step === 'waiting_daily_limit' ? 'WAITING: daily image limit (resets 00:00 UTC)' : 'QUEUED';
  const p = job.progress;
  if (!p) return 'RUNNING';
  const step = variantLabel(p.step) || 'WORKING';
  return p.total > 0 ? `${step} · ${p.done}/${p.total}` : step;
}

/** Newest first, active jobs on top, at most `limit`. */
export function visibleJobs(jobs: readonly GalleryJob[], limit = 8): GalleryJob[] {
  return [...jobs]
    .sort((a, b) => {
      const act = Number(isActiveJob(b)) - Number(isActiveJob(a));
      if (act !== 0) return act;
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
    })
    .slice(0, limit);
}

/** A forge pick: approved knight looks for this archetype and gender. */
export function knightLookOptions(assets: readonly GalleryAsset[], archetype: string, gender: string): GalleryAsset[] {
  return assets
    .filter((a) => a.kind === 'knight' && a.status === 'approved' && a.archetype === archetype && a.gender === gender)
    .sort((a, b) => {
      if (a.built_in !== b.built_in) return a.built_in ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
}

export function formatCreditDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

export function shortDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
