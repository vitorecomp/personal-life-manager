import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CompanionNudge } from '@hermes/ui';
import { listCompanionNudges } from './api';

export const COMPANION_NUDGES_QUERY_KEY = ['companion-nudges'] as const;

/** Frieren's proactive nudges (`/api/companion/nudges`), shared by the lane badge and the popover. */
export function useCompanionNudges(): CompanionNudge[] {
  const { data: rawNudges = [] } = useQuery({
    queryKey: COMPANION_NUDGES_QUERY_KEY,
    queryFn: async () => {
      try {
        return await listCompanionNudges();
      } catch {
        return [];
      }
    },
  });
  return useMemo(
    () =>
      rawNudges.map((n) => ({
        id: String(n.id),
        title: String(n.title || 'TACTICAL_NUDGE'),
        message: String(n.message || ''),
        module: n.category || 'general',
      })),
    [rawNudges],
  );
}
