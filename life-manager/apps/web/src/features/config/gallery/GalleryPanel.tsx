import React, { useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GALLERY_JOBS_QUERY_KEY, galleryCreditsQuery, galleryErrorMessage, galleryListQuery, listGalleryJobs } from './galleryApi';
import { CreditsBox } from './CreditsBox';
import { GenerateBox } from './GenerateBox';
import { GalleryFilters, GalleryGrid } from './GalleryGrid';
import { JobsBox } from './JobsBox';
import { ReviewDrawer } from './ReviewDrawer';
import { DEFAULT_GALLERY_FILTER, filterGallery, isActiveJob, type GalleryFilter } from './galleryModel';
import './gallery.css';

export interface GalleryPanelProps {
  /** Opening filter (e.g. visitors only, from the GUILD tab's link). */
  initialFilter?: Partial<GalleryFilter>;
}

/**
 * Config › GALLERY: the knight and visitor characters the guild hall draws. Credits, a generation
 * form, the live job list (`gallery_job_updated`), a filterable card grid and a review drawer.
 * Everything goes through `/api/gallery/*`: the image model and the pixelator run server-side.
 */
export function GalleryPanel({ initialFilter }: GalleryPanelProps): React.ReactElement {
  const [filter, setFilter] = useState<GalleryFilter>({ ...DEFAULT_GALLERY_FILTER, ...initialFilter });
  const [openId, setOpenId] = useState<string | null>(null);

  const serverFilter = {
    kind: filter.kind === 'all' ? null : filter.kind,
    status: filter.status === 'all' ? null : filter.status,
  };
  const assetsQuery = useQuery(galleryListQuery(serverFilter));
  const creditsQuery = useQuery(galleryCreditsQuery);
  const jobsQuery = useQuery({
    queryKey: GALLERY_JOBS_QUERY_KEY,
    queryFn: listGalleryJobs,
    // The SSE stream patches jobs live; this only catches up if an event was missed.
    refetchInterval: (q) => ((q.state.data ?? []).some(isActiveJob) ? 15000 : false),
  });

  const assets = assetsQuery.data ?? [];
  const shown = useMemo(() => filterGallery(assets, filter), [assets, filter]);
  const openAsset = openId ? (assets.find((a) => a.id === openId) ?? null) : null;
  const open = (id: string) => setOpenId(id);
  const closeDrawer = useCallback(() => setOpenId(null), []);

  const pendingCount = assets.filter((a) => a.status === 'pending').length;

  return (
    <div className="plm-gallery" data-testid="char-gallery-panel">
      <p className="plm-gallery-note" style={{ maxWidth: 900 }}>
        Characters for the guild hall: knight looks (picked in the forge) and tavern visitors. New art is generated and
        pixelated on the server, then waits here as <strong style={{ color: '#f59e0b' }}>PENDING</strong> until you approve it.
      </p>
      <div className="plm-gallery__top">
        <CreditsBox credits={creditsQuery.data} loading={creditsQuery.isLoading} error={creditsQuery.error} onOpenAsset={open} />
        <GenerateBox balance={creditsQuery.data?.balance ?? null} configured={creditsQuery.data?.generator_configured ?? true}
          initialKind={initialFilter?.kind === 'visitor' ? 'visitor' : 'knight'}
        />
        <JobsBox jobs={jobsQuery.data ?? []} loading={jobsQuery.isLoading} error={jobsQuery.error} onOpenAsset={open} />
      </div>

      <GalleryFilters filter={filter} onChange={setFilter} count={shown.length} />
      {pendingCount > 0 && filter.status !== 'pending' && (
        <div className="plm-gallery-row">
          <span className="plm-gallery-note" style={{ color: '#f59e0b' }}>
            {pendingCount} waiting for review.
          </span>
          <button type="button" className="plm-gallery-btn plm-gallery-btn--small" data-testid="char-gallery-show-pending" onClick={() => setFilter({ ...filter, status: 'pending' })}>
            [SHOW PENDING]
          </button>
        </div>
      )}
      {assetsQuery.isLoading && <span className="plm-gallery-note">Loading characters…</span>}
      {assetsQuery.isError && (
        <div className="plm-gallery-error" role="alert" data-testid="char-gallery-error">
          GALLERY API UNREACHABLE ({galleryErrorMessage(assetsQuery.error)}). The hall keeps its built-in characters.
        </div>
      )}
      {!assetsQuery.isLoading && !assetsQuery.isError && shown.length === 0 && (
        <span className="plm-gallery-note" data-testid="char-gallery-empty">
          No character matches these filters.
        </span>
      )}
      <GalleryGrid assets={shown} selectedId={openId} onOpen={open} />

      {openId && <ReviewDrawer assetId={openId} initial={openAsset} balance={creditsQuery.data?.balance ?? null} onClose={closeDrawer} />}
    </div>
  );
}
