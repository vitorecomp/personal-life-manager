import React, { useId } from 'react';
import { FuiPanel, FUI_TOKENS, WaffleGrid10x20 } from '@hermes/ui';
import { allocationKeyColor, allocationKeyLabel, formatChartTime, type AllocationDriftView } from '../../api';
import type { PortfolioData } from '../../hooks/usePortfolioData';
import { ACTIVE_CONTROL_BUTTON_STYLE, CONTROL_BUTTON_STYLE } from '../../stockCycleStyles';

type AllocationDriftSectionProps = Pick<
  PortfolioData,
  'allocationBy' | 'setAllocationBy' | 'allocationView' | 'allocationLoading' | 'waffleItems'
>;

const CHART_HEIGHT = 180;
const COLUMN_WIDTH = 10;
const COLUMN_GAP = 2;
/** Drift beyond this many percentage points is flagged. */
export const DRIFT_ALERT_PP = 5;

/** Weekly 100%-stacked bars with a hatched TARGET bar at the end (rects only, no pies). */
export function AllocationStackedBars({ view, by }: { view: AllocationDriftView; by: 'class' | 'currency' }) {
  const patternBase = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const colorFor = (key: string) => allocationKeyColor(key, by, view.keys.indexOf(key));
  const n = view.columns.length;
  const targetX = n * (COLUMN_WIDTH + COLUMN_GAP) + COLUMN_WIDTH;
  const width = targetX + COLUMN_WIDTH * 2;
  const y = (start: number, pct: number) => CHART_HEIGHT - ((start + pct) / 100) * CHART_HEIGHT;
  const h = (pct: number) => (pct / 100) * CHART_HEIGHT;

  return (
    <svg
      data-testid="allocation-stacked-bars"
      data-column-count={n}
      viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
      preserveAspectRatio="none"
      width="100%"
      height={CHART_HEIGHT}
      role="img"
      aria-label="Weekly allocation by group, 100% stacked, with the target allocation hatched at the end"
      style={{ display: 'block', backgroundColor: FUI_TOKENS.bgCarbon, borderRadius: '0px' }}
    >
      <defs>
        {view.keys.map((key, idx) => (
          <pattern
            key={key}
            id={`${patternBase}-hatch-${idx}`}
            patternUnits="userSpaceOnUse"
            width="6"
            height="6"
            patternTransform="rotate(45)"
          >
            <rect width="6" height="6" fill={FUI_TOKENS.bgCarbon} />
            <rect width="2" height="6" fill={colorFor(key)} />
          </pattern>
        ))}
      </defs>
      {view.columns.map((col, i) => (
        <g key={col.time} data-alloc-column={i}>
          {col.segments.map((seg) => (
            <rect
              key={seg.key}
              data-alloc-segment={seg.key}
              x={i * (COLUMN_WIDTH + COLUMN_GAP)}
              y={y(seg.start, seg.pct)}
              width={COLUMN_WIDTH}
              height={h(seg.pct)}
              fill={colorFor(seg.key)}
            />
          ))}
        </g>
      ))}
      {view.target && (
        <g data-alloc-target="true">
          {view.target.map((seg) => (
            <rect
              key={seg.key}
              data-alloc-target-segment={seg.key}
              x={targetX}
              y={y(seg.start, seg.pct)}
              width={COLUMN_WIDTH * 2}
              height={h(seg.pct)}
              fill={`url(#${patternBase}-hatch-${view.keys.indexOf(seg.key)})`}
              stroke={colorFor(seg.key)}
              strokeWidth={0.5}
            />
          ))}
        </g>
      )}
    </svg>
  );
}

/** 4) Allocation drift: weekly stacked bars by class (or currency), hatched targets, current waffle. */
export function AllocationDriftSection({
  allocationBy,
  setAllocationBy,
  allocationView,
  allocationLoading,
  waffleItems,
}: AllocationDriftSectionProps) {
  const view = allocationView;
  const first = view?.columns[0];
  const last = view?.columns[view.columns.length - 1];

  return (
    <FuiPanel
      data-testid="portfolio-allocation-section"
      headerProps={{ title: 'ALLOCATION DRIFT // WEEKLY 100% STACK VS TARGET', code: allocationBy.toUpperCase(), accent: 'amber' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
        <div style={{ display: 'flex', gap: '4px', borderRadius: '0px' }}>
          <button
            type="button"
            data-testid="allocation-by-class"
            aria-pressed={allocationBy === 'class'}
            onClick={() => setAllocationBy('class')}
            style={allocationBy === 'class' ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            BY CLASS
          </button>
          <button
            type="button"
            data-testid="allocation-by-currency"
            aria-pressed={allocationBy === 'currency'}
            onClick={() => setAllocationBy('currency')}
            style={allocationBy === 'currency' ? ACTIVE_CONTROL_BUTTON_STYLE : CONTROL_BUTTON_STYLE}
          >
            BY CURRENCY
          </button>
        </div>

        {!view || view.columns.length === 0 ? (
          <div style={{ fontSize: '12px', color: FUI_TOKENS.inkMuted, padding: '12px 0', borderRadius: '0px' }}>
            {allocationLoading ? 'LOADING ALLOCATION HISTORY…' : 'NO ALLOCATION HISTORY FOR THIS RANGE'}
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
              gap: '12px',
              borderRadius: '0px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0, borderRadius: '0px' }}>
              <AllocationStackedBars view={view} by={allocationBy} />
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '12px',
                  color: FUI_TOKENS.inkMuted,
                  borderRadius: '0px',
                }}
              >
                <span>{first ? formatChartTime(first.time) : ''}</span>
                <span>{last ? formatChartTime(last.time) : ''}</span>
                <span>{view.target ? '//// TARGET' : 'NO TARGETS SET'}</span>
              </div>
              <table data-testid="allocation-drift-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                <thead>
                  <tr style={{ color: FUI_TOKENS.inkMuted }}>
                    <th style={{ textAlign: 'left', padding: '4px' }}>GROUP</th>
                    <th style={{ textAlign: 'right', padding: '4px' }}>NOW</th>
                    <th style={{ textAlign: 'right', padding: '4px' }}>TARGET</th>
                    <th style={{ textAlign: 'right', padding: '4px' }}>DRIFT</th>
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((row) => {
                    const alert = row.driftPp !== null && Math.abs(row.driftPp) > DRIFT_ALERT_PP;
                    return (
                      <tr key={row.key} data-testid={`allocation-drift-row-${row.key}`} data-drift-alert={alert ? 'true' : 'false'}>
                        <td style={{ padding: '4px' }}>
                          <span
                            aria-hidden="true"
                            style={{
                              display: 'inline-block',
                              width: '10px',
                              height: '10px',
                              marginRight: '6px',
                              backgroundColor: row.color,
                              verticalAlign: 'middle',
                            }}
                          />
                          {row.label || allocationKeyLabel(row.key, allocationBy)}
                        </td>
                        <td style={{ padding: '4px', textAlign: 'right' }}>{row.currentPct.toFixed(1)}%</td>
                        <td style={{ padding: '4px', textAlign: 'right' }}>
                          {row.targetPct === null ? '—' : `${row.targetPct.toFixed(1)}%`}
                        </td>
                        <td
                          style={{
                            padding: '4px',
                            textAlign: 'right',
                            color: alert ? FUI_TOKENS.accentAmber : FUI_TOKENS.inkMuted,
                            fontWeight: alert ? 700 : 400,
                          }}
                        >
                          {row.driftPp === null ? '—' : `${row.driftPp > 0 ? '+' : ''}${row.driftPp.toFixed(1)} PP`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {view.target && Math.abs(view.targetSumPct - 100) > 0.5 && (
                <div style={{ fontSize: '12px', color: FUI_TOKENS.accentAmber, borderRadius: '0px' }}>
                  TARGETS SUM TO {view.targetSumPct.toFixed(1)}% (NOT 100%)
                </div>
              )}
            </div>
            <WaffleGrid10x20
              data-testid="portfolio-waffle"
              title="CURRENT ALLOCATION // 10X20 WAFFLE"
              items={waffleItems}
              showTargetDriftWarning={false}
            />
          </div>
        )}
      </div>
    </FuiPanel>
  );
}
