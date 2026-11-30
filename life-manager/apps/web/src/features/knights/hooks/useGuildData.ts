import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KNIGHT_ACTIVITY_QUERY_KEY, type KnightActivityMap } from '../../../shared/api/useEventStream';
import { getGuildState, listAgentRuns, listPendingMcpApprovals } from '../api';
import type { GuildState, KnightActivity, McpApproval } from '../guildTypes';

export const GUILD_STATE_KEY = ['guild-state'] as const;
export const GUILD_APPROVALS_KEY = ['mcp-approvals', 'guild'] as const;
export const GUILD_POLL_MS = 5000;

const EMPTY_STATE: GuildState = {
  knights: [],
  queue: [],
  visitors: [],
  capacity: { active: 0 },
  policy: {},
  gateway_online: true,
  generated_at: '',
};

/**
 * The hall snapshot (`GET /api/guild/state`, polled and invalidated by `knight_run_updated`), the
 * pending app MCP approvals (shrine) and the per-knight activity the event stream records.
 */
export function useGuildData() {
  const queryClient = useQueryClient();
  const stateQuery = useQuery({
    queryKey: GUILD_STATE_KEY,
    queryFn: getGuildState,
    refetchInterval: GUILD_POLL_MS,
    staleTime: 1500,
  });
  const approvalsQuery = useQuery({
    queryKey: GUILD_APPROVALS_KEY,
    queryFn: async (): Promise<McpApproval[]> => {
      try {
        return await listPendingMcpApprovals();
      } catch {
        return [];
      }
    },
    refetchInterval: GUILD_POLL_MS * 2,
  });
  const activityQuery = useQuery<KnightActivityMap>({
    queryKey: KNIGHT_ACTIVITY_QUERY_KEY,
    // Only the event stream writes this; a refetch keeps what it has.
    queryFn: () => queryClient.getQueryData<KnightActivityMap>(KNIGHT_ACTIVITY_QUERY_KEY) ?? {},
    initialData: {},
    staleTime: Number.POSITIVE_INFINITY,
  });
  return {
    state: stateQuery.data ?? EMPTY_STATE,
    loaded: stateQuery.isSuccess,
    error: stateQuery.error as Error | null,
    fetchedAt: stateQuery.dataUpdatedAt,
    approvals: approvalsQuery.data ?? [],
    activity: (activityQuery.data ?? {}) as Record<string, KnightActivity>,
    refresh: () => {
      void queryClient.invalidateQueries({ queryKey: GUILD_STATE_KEY });
      void queryClient.invalidateQueries({ queryKey: GUILD_APPROVALS_KEY });
    },
  };
}

export function useKnightRuns(agentId: string | null) {
  return useQuery({
    queryKey: ['guild-runs', agentId],
    enabled: Boolean(agentId),
    queryFn: async () => {
      try {
        return await listAgentRuns(agentId!, 8);
      } catch {
        return [];
      }
    },
  });
}

/** `false` while the tab is hidden. */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'));
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

/** `Date.now()` refreshed every `intervalMs` while enabled. */
export function useNow(intervalMs: number, enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}
