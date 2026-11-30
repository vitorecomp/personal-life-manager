import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../shared/api/http';
import {
  galleryErrorMessage,
  normalizeGalleryAsset,
  normalizeGalleryCredits,
  normalizeGalleryJob,
  normalizeRepixelatePreview,
  parseTags,
  type GalleryAsset,
} from './galleryApi';
import {
  DEFAULT_GALLERY_FILTER,
  canDelete,
  creditCost,
  filterGallery,
  generateProblem,
  jobPercent,
  jobStepLabel,
  jobTitle,
  knightLookOptions,
  reviewActions,
  visibleJobs,
} from './galleryModel';

const asset = (over: Record<string, unknown>): GalleryAsset =>
  normalizeGalleryAsset({ id: 'a', kind: 'knight', name: 'A', status: 'approved', meta: { archetype: 'paladin', gender: 'male' }, ...over });

describe('gallery normalization', () => {
  it('reads the contract shape: meta, review status, poses left, used by, pixelation, versioned urls', () => {
    const a = normalizeGalleryAsset({
      id: 'g1',
      kind: 'knight',
      name: 'Ser Ash',
      review_status: 'pending',
      meta: { archetype: 'lore_warden', gender: 'female', style_notes: 'teal cloak', pixelation: { colors: 12, outline: false, bg_tolerance: 40, erode: 1 } },
      tags: ['teal', 'night'],
      pose_allowance: 16,
      pose_generations_used: 9,
      used_by: [{ id: 'k1', name: 'Lyra' }, 'k2'],
      sheet_url: '/api/game/assets/g1/sheet.png',
      updated_at: '2026-11-30T10:00:00Z',
    });
    expect(a).toMatchObject({
      status: 'pending',
      archetype: 'lore_warden',
      gender: 'female',
      style_notes: 'teal cloak',
      tags: ['teal', 'night'],
      poses_left: 7,
      used_by: [
        { id: 'k1', name: 'Lyra' },
        { id: 'k2', name: 'k2' },
      ],
      pixelation: { colors: 12, outline: false, tolerance: 40, erode: 1 },
      built_in: false,
      placeholder: false,
    });
    expect(a.sheet_url).toBe('/api/game/assets/g1/sheet.png?v=2026-11-30T10%3A00%3A00Z');
    expect(a.portrait_url).toContain('/api/gallery/g1/portrait.png?v=');
    // Built-ins are code-drawn placeholders unless told otherwise; `origin` decides when present.
    expect(normalizeGalleryAsset({ id: 'b', built_in: true }).placeholder).toBe(true);
    expect(normalizeGalleryAsset({ id: 'c', origin: 'placeholder' }).placeholder).toBe(true);
    expect(normalizeGalleryAsset({ id: 'd', origin: 'ai', generating: true, job_id: 'j1' })).toMatchObject({ placeholder: false, generating: true, job_id: 'j1' });
  });

  it('reads jobs, credits and dry-run previews (base64 or urls)', () => {
    const job = normalizeGalleryJob({ id: 'j1', status: 'running', params: { kind: 'visitor', look: 'scribe', gender: 'mixed' }, progress: { step: 'poses', done: 3, total: 8 } });
    expect(job).toMatchObject({ status: 'running', params: { kind: 'visitor', look: 'scribe', gender: 'mixed' }, progress: { step: 'poses', done: 3, total: 8 } });
    expect(
      normalizeGalleryCredits({
        balance: 4,
        log: [{ id: 'l1', delta: -1, balance_after: 4, reason: 'job_reserved', job_id: 'j1', note: null, at: 'x' }],
        poses_per_credit: 16,
        generator_configured: false,
        daily_limit: 40,
        generations_left_today: 31,
      }),
    ).toMatchObject({
      balance: 4,
      log: [{ delta: -1, reason: 'job_reserved', job_id: 'j1', balance_after: 4 }],
      generator_configured: false,
      daily_limit: 40,
      generations_left_today: 31,
    });
    expect(normalizeRepixelatePreview({ sheet_png_base64: 'AAAA', portrait_url: '/api/x.png' })).toEqual({
      sheet_url: 'data:image/png;base64,AAAA',
      portrait_url: '/api/x.png',
      warnings: [],
    });
    // The backend's RepixelateGalleryResponse.
    expect(
      normalizeRepixelatePreview({ dry_run: true, sheet_data_url: 'data:image/png;base64,S', portrait_data_url: 'data:image/png;base64,P', warnings: ['sleep'], asset: null }),
    ).toEqual({ sheet_url: 'data:image/png;base64,S', portrait_url: 'data:image/png;base64,P', warnings: ['sleep'] });
    expect(normalizeRepixelatePreview({ preview: { sheet: 'data:image/png;base64,BBBB' } }).sheet_url).toBe('data:image/png;base64,BBBB');
  });

  it('explains refusals: credits short, conflicts, limits, not configured', () => {
    expect(galleryErrorMessage(new ApiError('payment_required', 402, { error: 'insufficient_credits', message: '2 needed, 1 left' }))).toBe(
      'Not enough credits (2 needed, 1 left). Add characters in the credits panel first.',
    );
    expect(galleryErrorMessage(new ApiError('conflict', 409, { error: 'conflict', message: 'Only queued jobs can be cancelled' }))).toBe(
      'Only queued jobs can be cancelled',
    );
    expect(galleryErrorMessage(new ApiError('x', 429, {}))).toMatch(/Daily generation limit/);
    expect(galleryErrorMessage(new ApiError('x', 503, { error: 'not_configured' }))).toMatch(/NANOBANANA_API/);
  });

  it('parses tags (commas, #, duplicates)', () => {
    expect(parseTags(' #teal, night ,Teal,, scholar')).toEqual(['teal', 'night', 'scholar']);
  });
});

describe('gallery model', () => {
  it('filters by kind, status, variant, gender and puts pending first', () => {
    const list = [
      asset({ id: 'k-app', created_at: '2026-01-01' }),
      asset({ id: 'k-pend', status: 'pending', meta: { archetype: 'vanguard', gender: 'female' } }),
      asset({ id: 'v1', kind: 'visitor', meta: { look: 'scribe', gender: 'female' } }),
      asset({ id: 'k-ret', status: 'retired' }),
    ];
    expect(filterGallery(list, DEFAULT_GALLERY_FILTER).map((a) => a.id)).toEqual(['k-pend', 'k-app', 'v1', 'k-ret']);
    expect(filterGallery(list, { ...DEFAULT_GALLERY_FILTER, kind: 'visitor' }).map((a) => a.id)).toEqual(['v1']);
    expect(filterGallery(list, { ...DEFAULT_GALLERY_FILTER, gender: 'female' }).map((a) => a.id)).toEqual(['k-pend', 'v1']);
    expect(filterGallery(list, { ...DEFAULT_GALLERY_FILTER, variant: 'vanguard' }).map((a) => a.id)).toEqual(['k-pend']);
    expect(filterGallery(list, { ...DEFAULT_GALLERY_FILTER, status: 'retired' }).map((a) => a.id)).toEqual(['k-ret']);
  });

  it('costs one credit per character and refuses when short', () => {
    expect(creditCost(3)).toBe(3);
    expect(generateProblem(3, 5)).toBeNull();
    expect(generateProblem(3, 2)).toMatch(/Not enough credits: 3 needed, 2 left/);
    expect(generateProblem(0, 5)).toMatch(/at least one/);
    expect(generateProblem(21, 50)).toMatch(/At most 20/);
    expect(generateProblem(2, null)).toBeNull();
  });

  it('labels jobs and their progress', () => {
    const job = normalizeGalleryJob({ id: 'j', status: 'running', params: { kind: 'knight', archetype: 'lore_warden', gender: 'female' }, progress: { step: 'pose_walk_se', done: 3, total: 8 } });
    expect(jobTitle(job)).toBe('KNIGHT · LORE WARDEN · FEMALE');
    expect(jobPercent(job)).toBe(38);
    expect(jobStepLabel(job)).toBe('POSE WALK SE · 3/8');
    expect(jobStepLabel({ ...job, status: 'failed', error: 'model refused' })).toBe('FAILED: model refused');
    expect(jobStepLabel({ ...job, progress: { step: 'pose:walk_ne', done: 4, total: 9 } })).toBe('POSE WALK NE · 4/9');
    expect(jobStepLabel({ ...job, status: 'queued', progress: { step: 'waiting_daily_limit', done: 0, total: 9 } })).toMatch(/daily image limit/);
    expect(jobPercent({ ...job, status: 'done' })).toBe(100);
    const older = normalizeGalleryJob({ id: 'old', status: 'done', created_at: '2026-11-30T09:00:00Z' });
    const newer = normalizeGalleryJob({ id: 'new', status: 'failed', created_at: '2026-11-30T11:00:00Z' });
    const active = normalizeGalleryJob({ id: 'act', status: 'queued', created_at: '2026-11-30T08:00:00Z' });
    expect(visibleJobs([older, newer, active]).map((j) => j.id)).toEqual(['act', 'new', 'old']);
  });

  it('offers review actions by status and deletes only unused non-built-ins', () => {
    expect(reviewActions('pending')).toEqual(['approve', 'reject']);
    expect(reviewActions('approved')).toEqual(['retire']);
    expect(reviewActions('retired')).toEqual(['approve']);
    expect(canDelete(asset({}))).toBe(true);
    expect(canDelete(asset({ built_in: true }))).toBe(false);
    expect(canDelete(asset({ used_by: [{ id: 'k1', name: 'Lyra' }] }))).toBe(false);
    expect(canDelete(asset({ generating: true }))).toBe(false);
  });

  it("picks the forge's looks: approved knights of that archetype and gender, built-ins last", () => {
    const list = [
      asset({ id: 'builtin', built_in: true, name: 'Paladin' }),
      asset({ id: 'ai', name: 'Ser Ash' }),
      asset({ id: 'pending', status: 'pending' }),
      asset({ id: 'female', meta: { archetype: 'paladin', gender: 'female' } }),
      asset({ id: 'visitor', kind: 'visitor', meta: { look: 'scribe', gender: 'male', archetype: 'paladin' } }),
    ];
    expect(knightLookOptions(list, 'paladin', 'male').map((a) => a.id)).toEqual(['ai', 'builtin']);
  });
});
