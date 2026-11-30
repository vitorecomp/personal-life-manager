import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { usePrivacyMask } from '@hermes/ui';
import {
  GALLERY_CREDITS_QUERY_KEY,
  GALLERY_JOBS_QUERY_KEY,
  cancelGalleryJob,
  galleryErrorMessage,
  type GalleryJob,
} from './galleryApi';
import { isActiveJob, jobPercent, jobStepLabel, jobTitle, visibleJobs } from './galleryModel';

/**
 * Live generation jobs: `gallery_job_updated` (SSE) patches each row's status and progress; a queued
 * job can be cancelled (its credit comes back), a finished one opens its new character for review.
 */
export function JobsBox({
  jobs,
  loading,
  error,
  onOpenAsset,
}: {
  jobs: readonly GalleryJob[];
  loading: boolean;
  error: unknown;
  onOpenAsset: (assetId: string) => void;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const { isMasked } = usePrivacyMask();
  const [problem, setProblem] = useState<string | null>(null);
  const shown = visibleJobs(jobs);
  const active = jobs.filter(isActiveJob).length;

  const cancel = useMutation({
    mutationFn: (id: string) => cancelGalleryJob(id),
    onSuccess: (_r, id) => {
      setProblem(null);
      queryClient.setQueryData<GalleryJob[]>(GALLERY_JOBS_QUERY_KEY, (prev) =>
        (prev ?? []).map((j) => (j.id === id ? { ...j, status: 'cancelled' } : j)),
      );
      void queryClient.invalidateQueries({ queryKey: GALLERY_JOBS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
    },
    onError: (e) => setProblem(galleryErrorMessage(e)),
  });

  return (
    <section className="plm-gallery-box" data-testid="char-gallery-jobs" aria-label="Generation jobs">
      <div className="plm-gallery-box__title">
        <span>JOBS</span>
        <span className="plm-gallery-note" data-testid="char-gallery-jobs-active">
          {active > 0 ? `${active} ACTIVE · one at a time` : 'IDLE'}
        </span>
      </div>
      {loading && <span className="plm-gallery-note">Loading…</span>}
      {Boolean(error) && (
        <div className="plm-gallery-error" role="alert">
          Could not load the jobs: {galleryErrorMessage(error)}
        </div>
      )}
      {problem && (
        <div className="plm-gallery-error" role="alert">
          {problem}
        </div>
      )}
      {!loading && shown.length === 0 && !error && <span className="plm-gallery-note">No generation yet.</span>}
      <ul className="plm-gallery-jobs">
        {shown.map((job) => {
          const pct = jobPercent(job);
          return (
            <li key={job.id} className="plm-gallery-job" data-status={job.status} data-testid={`char-gallery-job-${job.id}`}>
              <div className="plm-gallery-row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{jobTitle(job)}</strong>
                {job.status === 'queued' && (
                  <button
                    type="button"
                    className="plm-gallery-btn plm-gallery-btn--small plm-gallery-btn--danger"
                    data-testid={`char-gallery-job-cancel-${job.id}`}
                    disabled={cancel.isPending}
                    onClick={() => cancel.mutate(job.id)}
                  >
                    [CANCEL]
                  </button>
                )}
                {job.status === 'done' && job.asset_id && (
                  <button
                    type="button"
                    className="plm-gallery-btn plm-gallery-btn--small"
                    data-testid={`char-gallery-job-review-${job.id}`}
                    onClick={() => onOpenAsset(job.asset_id!)}
                  >
                    [REVIEW]
                  </button>
                )}
              </div>
              {(job.status === 'running' || job.status === 'queued') && (
                <div
                  className="plm-gallery-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  aria-label={`${jobTitle(job)} progress`}
                  data-testid={`char-gallery-job-progress-${job.id}`}
                >
                  <span style={{ width: `${pct}%` }} />
                </div>
              )}
              <span className="plm-gallery-note" style={{ color: job.status === 'failed' ? '#eb4511' : undefined }}>
                {jobStepLabel(job)}
              </span>
              {job.params.style_notes && (
                <span className="plm-gallery-note" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  “{isMasked ? '•••• ••••' : job.params.style_notes}”
                </span>
              )}
              {job.params.assign_to_agent_id && <span className="plm-gallery-note">→ for a knight (assigned once approved)</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
