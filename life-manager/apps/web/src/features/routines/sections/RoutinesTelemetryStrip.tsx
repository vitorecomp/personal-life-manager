import React from 'react';
import { BinaryDotMatrix8x12, FUI_TOKENS } from '@hermes/ui';
import type { RoutinesData } from '../hooks/useRoutinesData';
import { safeNumber } from '../routinesModel';

export type RoutinesTelemetryStripProps = Pick<
  RoutinesData,
  'matrix96' | 'liveAdherencePct' | 'maxCurrentStreak' | 'heatmap365' | 'analytics'
>;

/** BinaryDotMatrix8x12 (96 cells), 365-day consistency heatmap and the streak leaderboard. */
export function RoutinesTelemetryStrip({
  matrix96,
  liveAdherencePct,
  maxCurrentStreak,
  heatmap365,
  analytics,
}: RoutinesTelemetryStripProps) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
        gap: '12px',
        alignItems: 'stretch',
        borderRadius: '0px',
      }}
    >
      {/* 8x12 Binary Dot Matrix (96 cells) */}
      <BinaryDotMatrix8x12
        values={matrix96}
        adherencePct={liveAdherencePct}
        streakCount={maxCurrentStreak}
      />

      {/* 365-Day Rectilinear Consistency Heatmap (0px SVG cells) */}
      <div
        data-testid="routines-heatmap-365d"
        data-fui-chart="heatmap-365d"
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: '6px',
          padding: '8px 10px',
          backgroundColor: FUI_TOKENS.bgCarbon,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
          borderRadius: '0px',
          overflowX: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderRadius: '0px',
          }}
        >
          <span style={{ color: FUI_TOKENS.inkMuted }}>CONSISTENCY_HEATMAP_365D</span>
          <span style={{ color: FUI_TOKENS.accentPhosphor }}>
            365 DAYS // {liveAdherencePct.toFixed(1)}%
          </span>
        </div>
        <svg
          width={318}
          height={42}
          viewBox="0 0 318 42"
          role="img"
          aria-label="365-day habit consistency heatmap"
          style={{ display: 'block', maxWidth: '100%', borderRadius: '0px' }}
        >
          {heatmap365.map((cell, idx) => {
            const col = Math.floor(idx / 7);
            const row = idx % 7;
            return (
              <rect
                key={idx}
                data-heatmap-cell={idx}
                x={col * 6}
                y={row * 6}
                width={4}
                height={4}
                rx={0}
                ry={0}
                fill={cell.fillHex}
              />
            );
          })}
        </svg>
      </div>

      {/* Per-Habit Streak Leaderboard */}
      <div
        data-testid="routines-streak-leaderboard"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
          padding: '8px 10px',
          backgroundColor: FUI_TOKENS.bgCarbon,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
          borderRadius: '0px',
          maxHeight: '110px',
          overflowY: 'auto',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            color: FUI_TOKENS.inkMuted,
            borderRadius: '0px',
          }}
        >
          <span>RESILIENT_STREAK_LEADERBOARD</span>
          <span>CUR / BEST (30D)</span>
        </div>
        {(analytics?.streaks ?? []).length === 0 ? (
          <span style={{ color: FUI_TOKENS.inkMuted }}>
            NO ACTIVE STREAK LOGS YET // Complete a habit step below.
          </span>
        ) : (
          (analytics?.streaks ?? []).slice(0, 5).map((s) => (
            <div
              key={s.routine_item_id || s.item_id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                color: FUI_TOKENS.inkStark,
                borderRadius: '0px',
              }}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {s.title}
              </span>
              <span style={{ color: FUI_TOKENS.accentOrange, flexShrink: 0 }}>
                {safeNumber(s.current_streak, 0)}D /{' '}
                {safeNumber(s.longest_streak ?? s.best_streak, 0)}D (
                {safeNumber(s.completion_rate_30d_pct, 0).toFixed(0)}%)
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
