import React from 'react';
import type { GalleryAsset, GalleryGender, GalleryKind, GalleryStatus } from './galleryApi';
import { GalleryPortrait, GallerySprite } from './GalleryArt';
import { assetVariant, isAiAsset, variantLabel, variantOptions, type GalleryFilter } from './galleryModel';

function Seg<T extends string>({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
  testId: string;
}): React.ReactElement {
  return (
    <span className="plm-gallery-label">
      {label}
      <span className="plm-gallery-seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={value === o.value} data-testid={`${testId}-${o.value}`} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </span>
    </span>
  );
}

export function StatusBadge({ status }: { status: GalleryStatus }): React.ReactElement {
  return (
    <span className="plm-gallery-badge" data-tone={status}>
      {status.toUpperCase()}
    </span>
  );
}

export function OriginBadge({ asset }: { asset: Pick<GalleryAsset, 'built_in' | 'placeholder'> }): React.ReactElement {
  return isAiAsset(asset) ? (
    <span className="plm-gallery-badge" data-tone="ai">
      AI
    </span>
  ) : (
    <span className="plm-gallery-badge" data-tone="placeholder" title="Code-drawn built-in">
      PLACEHOLDER
    </span>
  );
}

export function GalleryFilters({
  filter,
  onChange,
  count,
}: {
  filter: GalleryFilter;
  onChange: (next: GalleryFilter) => void;
  count: number;
}): React.ReactElement {
  return (
    <div className="plm-gallery-filters" data-testid="char-gallery-filters">
      <Seg<GalleryKind | 'all'>
        label="KIND"
        testId="char-gallery-filter-kind"
        value={filter.kind}
        options={[
          { value: 'all', label: 'ALL' },
          { value: 'knight', label: 'KNIGHTS' },
          { value: 'visitor', label: 'VISITORS' },
        ]}
        onChange={(kind) => onChange({ ...filter, kind, variant: 'all' })}
      />
      <Seg<GalleryStatus | 'all'>
        label="STATUS"
        testId="char-gallery-filter-status"
        value={filter.status}
        options={[
          { value: 'all', label: 'ALL' },
          { value: 'pending', label: 'PENDING' },
          { value: 'approved', label: 'APPROVED' },
          { value: 'rejected', label: 'REJECTED' },
          { value: 'retired', label: 'RETIRED' },
        ]}
        onChange={(status) => onChange({ ...filter, status })}
      />
      <label className="plm-gallery-label" style={{ minWidth: 150 }}>
        {filter.kind === 'visitor' ? 'LOOK' : filter.kind === 'knight' ? 'ARCHETYPE' : 'ARCHETYPE / LOOK'}
        <select
          className="plm-gallery-select"
          data-testid="char-gallery-filter-variant"
          value={filter.variant}
          onChange={(e) => onChange({ ...filter, variant: e.target.value })}
        >
          <option value="all">all</option>
          {variantOptions(filter.kind).map((v) => (
            <option key={v} value={v}>
              {variantLabel(v).toLowerCase()}
            </option>
          ))}
        </select>
      </label>
      <Seg<GalleryGender | 'all'>
        label="GENDER"
        testId="char-gallery-filter-gender"
        value={filter.gender}
        options={[
          { value: 'all', label: 'ALL' },
          { value: 'male', label: 'MALE' },
          { value: 'female', label: 'FEMALE' },
        ]}
        onChange={(gender) => onChange({ ...filter, gender })}
      />
      <span className="plm-gallery-note" style={{ marginLeft: 'auto', alignSelf: 'center' }} data-testid="char-gallery-count">
        {count} CHARACTER{count === 1 ? '' : 'S'}
      </span>
    </div>
  );
}

export function GalleryCard({
  asset,
  selected,
  onOpen,
}: {
  asset: GalleryAsset;
  selected: boolean;
  onOpen: () => void;
}): React.ReactElement {
  const variant = assetVariant(asset);
  return (
    <button
      type="button"
      className="plm-gallery-card"
      data-status={asset.status}
      aria-pressed={selected}
      aria-label={`${asset.name}, ${asset.kind}, ${asset.status}`}
      data-testid={`char-gallery-card-${asset.id}`}
      onClick={onOpen}
    >
      <span className="plm-gallery-card__art">
        <GalleryPortrait asset={asset} alt={`${asset.name} portrait`} />
        <GallerySprite asset={asset} animation="idle" scale={2} alt={`${asset.name} idle sprite`} testId={`char-gallery-sprite-${asset.id}`} />
      </span>
      <span className="plm-gallery-card__name">{asset.name}</span>
      <span className="plm-gallery-card__meta">
        {asset.kind.toUpperCase()} · {variant ? variantLabel(variant) : 'ANY'} · {(asset.gender ?? '—').toUpperCase()}
      </span>
      <span className="plm-gallery-row" style={{ gap: 4 }}>
        {asset.generating ? (
          <span className="plm-gallery-badge" data-tone="ai">
            GENERATING…
          </span>
        ) : (
          <StatusBadge status={asset.status} />
        )}
        <OriginBadge asset={asset} />
        {isAiAsset(asset) && !asset.generating && (
          <span className="plm-gallery-note" title="Pose generations left before they cost a credit">
            {asset.poses_left}/{asset.pose_allowance} poses
          </span>
        )}
      </span>
      {asset.tags.length > 0 && (
        <span className="plm-gallery-tags">
          {asset.tags.slice(0, 5).map((t) => (
            <span key={t} className="plm-gallery-tag">
              #{t}
            </span>
          ))}
        </span>
      )}
      <span className="plm-gallery-note" data-testid={`char-gallery-used-by-${asset.id}`}>
        {asset.used_by.length > 0 ? `USED BY ${asset.used_by.map((u) => u.name).join(', ')}` : asset.kind === 'visitor' ? 'TAVERN VISITOR' : 'UNUSED'}
      </span>
    </button>
  );
}

export function GalleryGrid({
  assets,
  selectedId,
  onOpen,
}: {
  assets: readonly GalleryAsset[];
  selectedId: string | null;
  onOpen: (id: string) => void;
}): React.ReactElement {
  return (
    <div className="plm-gallery-grid" data-testid="char-gallery-grid">
      {assets.map((a) => (
        <GalleryCard key={a.id} asset={a} selected={a.id === selectedId} onOpen={() => onOpen(a.id)} />
      ))}
    </div>
  );
}
