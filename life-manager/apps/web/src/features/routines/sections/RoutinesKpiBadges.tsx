import React from 'react';
import { FuiBadge } from '@hermes/ui';
import type { RoutinesData } from '../hooks/useRoutinesData';

export type RoutinesKpiBadgesProps = Pick<
  RoutinesData,
  | 'routines'
  | 'totalHabitItemsCount'
  | 'activeProfile'
  | 'liveAdherencePct'
  | 'maxCurrentStreak'
  | 'maxLongestStreak'
>;

/** Summary KPI badges: stacks/habits count, active profile, 30d consistency, top streak. */
export function RoutinesKpiBadges({
  routines,
  totalHabitItemsCount,
  activeProfile,
  liveAdherencePct,
  maxCurrentStreak,
  maxLongestStreak,
}: RoutinesKpiBadgesProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '8px',
        alignItems: 'center',
        borderRadius: '0px',
      }}
    >
      <FuiBadge tone="phosphor">
        ACTIVE STACKS: {routines.length} • HABITS: {totalHabitItemsCount}
      </FuiBadge>
      <FuiBadge tone="orange">PROFILE: {activeProfile.toUpperCase()}</FuiBadge>
      <FuiBadge tone="cyan">
        30D CONSISTENCY: {liveAdherencePct.toFixed(1)}%
      </FuiBadge>
      <FuiBadge tone="amber">
        TOP STREAK: {maxCurrentStreak}D (RECORD {maxLongestStreak}D)
      </FuiBadge>
    </div>
  );
}
