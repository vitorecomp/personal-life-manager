import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  GALLERY_CREDITS_QUERY_KEY,
  GALLERY_JOBS_QUERY_KEY,
  createGalleryJobs,
  galleryErrorMessage,
  type CreateGalleryJobsBody,
  type GalleryJob,
  type GalleryJobGender,
  type GalleryKind,
} from './galleryApi';
import {
  GENERATE_MAX_COUNT,
  STYLE_NOTES_MAX,
  creditCost,
  generateProblem,
  variantLabel,
  variantOptions,
} from './galleryModel';

const ANY = '';

/**
 * [GENERATE CHARACTERS]: count, kind, archetype (knights) or look (visitors), gender (mixed alternates)
 * and style notes. Shows the credit cost against the balance and refuses when it is short; the
 * server reserves the credits and queues one job per character (worked one at a time).
 */
export function GenerateBox({
  balance,
  configured = true,
  initialKind = 'knight',
}: {
  balance: number | null;
  configured?: boolean;
  initialKind?: GalleryKind;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const [count, setCount] = useState(1);
  const [kind, setKind] = useState<GalleryKind>(initialKind);
  const [variant, setVariant] = useState<string>(ANY);
  const [gender, setGender] = useState<GalleryJobGender>('mixed');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  const cost = creditCost(count);
  const problem = configured ? generateProblem(count, balance) : 'Image generation is not configured: set NANOBANANA_API in .env.';
  const short = balance !== null && cost > balance;

  const generate = useMutation({
    mutationFn: (body: CreateGalleryJobsBody) => createGalleryJobs(body),
    onSuccess: (jobs) => {
      queryClient.setQueryData<GalleryJob[]>(GALLERY_JOBS_QUERY_KEY, (prev) => {
        const known = new Set(jobs.map((j) => j.id));
        return [...jobs, ...(prev ?? []).filter((j) => !known.has(j.id))];
      });
      void queryClient.invalidateQueries({ queryKey: GALLERY_JOBS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
      const n = jobs.length || count;
      setStatus({ text: `Queued ${n} character${n === 1 ? '' : 's'}: they appear as PENDING once drawn.`, error: false });
    },
    onError: (e) => setStatus({ text: galleryErrorMessage(e), error: true }),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (problem) {
      setStatus({ text: problem, error: true });
      return;
    }
    const body: CreateGalleryJobsBody = { count, kind, gender };
    if (variant) {
      if (kind === 'knight') body.archetype = variant;
      else body.look = variant;
    }
    if (notes.trim()) body.style_notes = notes.trim().slice(0, STYLE_NOTES_MAX);
    setStatus(null);
    generate.mutate(body);
  };

  return (
    <form className="plm-gallery-box" data-testid="char-gallery-generate" aria-label="Generate characters" onSubmit={submit}>
      <div className="plm-gallery-box__title">
        <span>GENERATE CHARACTERS</span>
        <span className="plm-gallery-note">portrait + base + 6 poses each</span>
      </div>
      <div className="plm-gallery-row" style={{ alignItems: 'flex-end' }}>
        <label className="plm-gallery-label" style={{ width: 72 }}>
          COUNT
          <input
            className="plm-gallery-input"
            type="number"
            min={1}
            max={GENERATE_MAX_COUNT}
            data-testid="char-gallery-gen-count"
            value={count}
            onChange={(e) => setCount(Math.floor(Number(e.target.value)))}
          />
        </label>
        <span className="plm-gallery-label">
          KIND
          <span className="plm-gallery-seg" role="group" aria-label="Kind">
            {(['knight', 'visitor'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                data-testid={`char-gallery-gen-kind-${k}`}
                onClick={() => {
                  setKind(k);
                  setVariant(ANY);
                }}
              >
                {k === 'knight' ? 'KNIGHT' : 'VISITOR'}
              </button>
            ))}
          </span>
        </span>
        <label className="plm-gallery-label" style={{ flex: '1 1 140px' }}>
          {kind === 'knight' ? 'ARCHETYPE' : 'LOOK'}
          <select className="plm-gallery-select" data-testid="char-gallery-gen-variant" value={variant} onChange={(e) => setVariant(e.target.value)}>
            <option value={ANY}>any (mixed)</option>
            {variantOptions(kind).map((v) => (
              <option key={v} value={v}>
                {variantLabel(v).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
      </div>
      <span className="plm-gallery-label">
        GENDER
        <span className="plm-gallery-seg" role="group" aria-label="Gender">
          {(['male', 'female', 'mixed'] as const).map((g) => (
            <button key={g} type="button" aria-pressed={gender === g} data-testid={`char-gallery-gen-gender-${g}`} onClick={() => setGender(g)}>
              {g.toUpperCase()}
            </button>
          ))}
        </span>
      </span>
      <label className="plm-gallery-label">
        STYLE NOTES (optional)
        <textarea
          className="plm-gallery-textarea"
          rows={2}
          maxLength={STYLE_NOTES_MAX}
          data-testid="char-gallery-gen-notes"
          placeholder="e.g. weathered steel, teal cloak, freckles"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
      <div className="plm-gallery-cost" data-testid="char-gallery-gen-cost" data-short={short ? 'true' : 'false'}>
        <span>
          COST <strong style={{ color: short ? '#eb4511' : '#f6f6f4' }}>{cost}</strong> CREDIT{cost === 1 ? '' : 'S'}
        </span>
        <span className="plm-gallery-note">BALANCE {balance ?? '—'}</span>
      </div>
      <button
        type="submit"
        className="plm-gallery-btn plm-gallery-btn--primary"
        data-testid="char-gallery-gen-submit"
        disabled={generate.isPending || Boolean(problem)}
        title={problem ?? undefined}
      >
        {generate.isPending ? '[QUEUEING…]' : `[✦ GENERATE ${count > 1 ? `${count} CHARACTERS` : 'CHARACTER'}]`}
      </button>
      {(status || (problem && short)) && (
        <span
          role="status"
          className={status?.error || (!status && problem) ? 'plm-gallery-error' : 'plm-gallery-ok'}
          data-testid="char-gallery-gen-status"
        >
          {status?.text ?? problem}
        </span>
      )}
    </form>
  );
}
