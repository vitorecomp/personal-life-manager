import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getAgentRun,
  getAgentTurnQueue,
  listAgentRuns,
  listAgents,
  listAgentTriggers,
  type AgentTrigger,
  type AgentWithTelemetry,
} from '../api';
import {
  FALLBACK_STARTER_KNIGHTS,
  computeKnightTelemetry,
  type ComputedKnightTelemetry,
} from '../knightsModel';
import type { ExtendedAgentRun } from '../components/BattleLogsPanel';
import { createKnightActions } from './knightActions';

/**
 * Knights arena state: agents / turn queue / runs / triggers queries merged with the local
 * optimistic overlays, the selected Knight and run, the SSE live-cast subscription, the UI flags
 * shared by the page sections, and the arena handlers.
 */
export function useKnightsData() {
  const queryClient = useQueryClient();

  const [selectedKnightId, setSelectedKnightId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [castingKnightId, setCastingKnightId] = useState<string | null>(null);
  const [redeployBusyId, setRedeployBusyId] = useState<string | null>(null);
  const [forgeOpen, setForgeOpen] = useState<boolean>(false);
  const [forgeMode, setForgeMode] = useState<'create' | 'edit'>('create');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isSavingPolicy, setIsSavingPolicy] = useState<boolean>(false);
  const [isDispatching, setIsDispatching] = useState<boolean>(false);
  const [isSubmittingForge, setIsSubmittingForge] = useState<boolean>(false);

  // Local overlay state so mutations reflect immediately alongside TanStack Query invalidation
  const [localKnightsOverlay, setLocalKnightsOverlay] = useState<AgentWithTelemetry[] | null>(
    null,
  );
  const [localKnightPatches, setLocalKnightPatches] = useState<
    Record<string, Partial<AgentWithTelemetry>>
  >({});
  const [deletedKnightIds, setDeletedKnightIds] = useState<Set<string>>(() => new Set());
  const [localRunsOverlay, setLocalRunsOverlay] = useState<ExtendedAgentRun[]>([]);

  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: async () => {
      try {
        const list = await listAgents();
        return list.length > 0 ? list : [...FALLBACK_STARTER_KNIGHTS];
      } catch {
        return [...FALLBACK_STARTER_KNIGHTS];
      }
    },
  });

  useEffect(() => {
    if (agentsQuery.data) {
      setLocalKnightsOverlay((prev) => {
        const filteredIncoming = agentsQuery.data.filter((a) => !deletedKnightIds.has(a.id));
        const merged = filteredIncoming.map((inc) => {
          const patch = localKnightPatches[inc.id];
          if (!patch) return inc;
          return {
            ...inc,
            ...patch,
            // Always prefer fresh server spend/token telemetry from `inc`
            spent_month_cents: inc.spent_month_cents,
            ...(inc as Record<string, any>).month_spent_cents !== undefined
              ? { month_spent_cents: (inc as Record<string, any>).month_spent_cents }
              : {},
            ep_used_tokens: inc.ep_used_tokens,
            ep_pct: inc.ep_pct,
            triggers: patch.triggers ?? inc.triggers,
          } as AgentWithTelemetry;
        });
        if (!prev) return merged;
        const incomingIds = new Set(filteredIncoming.map((a) => a.id));
        const localOnly = prev.filter(
          (k) => !incomingIds.has(k.id) && !deletedKnightIds.has(k.id),
        );
        return [...merged, ...localOnly];
      });
    }
  }, [agentsQuery.data, localKnightPatches, deletedKnightIds]);

  const rawKnights: AgentWithTelemetry[] = useMemo(() => {
    return localKnightsOverlay ?? agentsQuery.data ?? [...FALLBACK_STARTER_KNIGHTS];
  }, [localKnightsOverlay, agentsQuery.data]);

  const queueQuery = useQuery({
    queryKey: ['agents-queue'],
    queryFn: async () => {
      try {
        return await getAgentTurnQueue();
      } catch {
        return [];
      }
    },
  });

  const runsQuery = useQuery({
    queryKey: ['agent-runs'],
    queryFn: async () => {
      try {
        return (await listAgentRuns({ limit: 25 })) as ExtendedAgentRun[];
      } catch {
        return [] as ExtendedAgentRun[];
      }
    },
  });

  const allRuns: ExtendedAgentRun[] = useMemo(() => {
    const serverRuns = (runsQuery.data ?? []) as ExtendedAgentRun[];
    const seen = new Set(serverRuns.map((r) => r.id));
    const merged = [...localRunsOverlay.filter((r) => !seen.has(r.id)), ...serverRuns];
    return merged;
  }, [runsQuery.data, localRunsOverlay]);

  const knights: ComputedKnightTelemetry[] = useMemo(() => {
    return rawKnights.map((raw) => {
      const latestRun = allRuns.find((r) => r.agent_id === raw.id) ?? null;
      return computeKnightTelemetry(raw as unknown as Record<string, any>, latestRun);
    });
  }, [rawKnights, allRuns]);

  const selectedKnight: ComputedKnightTelemetry | null = useMemo(() => {
    if (knights.length === 0) return null;
    if (selectedKnightId) {
      const found = knights.find((k) => k.id === selectedKnightId);
      if (found) return found;
    }
    return knights[0];
  }, [knights, selectedKnightId]);

  const activeRunId = selectedRunId ?? allRuns[0]?.id ?? null;

  const runDetailQuery = useQuery({
    queryKey: ['agent-run-detail', activeRunId],
    enabled: Boolean(activeRunId),
    queryFn: async () => {
      if (!activeRunId) return null;
      const localMatch = localRunsOverlay.find((r) => r.id === activeRunId);
      try {
        const fetched = (await getAgentRun(activeRunId)) as ExtendedAgentRun;
        if (fetched && typeof fetched.id === 'string' && fetched.id.length > 0) {
          return fetched;
        }
        return localMatch ?? allRuns.find((r) => r.id === activeRunId) ?? null;
      } catch {
        return localMatch ?? allRuns.find((r) => r.id === activeRunId) ?? null;
      }
    },
  });

  const selectedRun: ExtendedAgentRun | null = useMemo(() => {
    if (runDetailQuery.data) return runDetailQuery.data;
    if (activeRunId) {
      return allRuns.find((r) => r.id === activeRunId) ?? null;
    }
    return allRuns[0] ?? null;
  }, [runDetailQuery.data, activeRunId, allRuns]);

  const triggersQuery = useQuery({
    queryKey: ['agent-triggers', selectedKnight?.id],
    enabled: Boolean(selectedKnight?.id),
    queryFn: async () => {
      if (!selectedKnight) return [] as AgentTrigger[];
      try {
        const list = await listAgentTriggers(selectedKnight.id);
        setLocalKnightsOverlay((prev) =>
          prev
            ? prev.map((k) => (k.id === selectedKnight.id ? { ...k, triggers: list } : k))
            : prev,
        );
        return list;
      } catch {
        return selectedKnight.triggers;
      }
    },
  });

  // Subscribe to SSE live cast state written by useEventStream
  const liveCastQuery = useQuery<{
    run_id?: string;
    runId?: string;
    agent_id?: string;
    agentId?: string;
    agent_slug?: string;
    agentSlug?: string;
    status?: string;
    receivedAt?: number;
    updatedAt?: number;
  } | null>({
    queryKey: ['knight-live-cast'],
    queryFn: () => null,
    staleTime: Infinity,
  });

  useEffect(() => {
    const payload = liveCastQuery.data;
    if (!payload) return;
    const rawId = payload.agent_id ?? payload.agentId;
    const rawSlug = payload.agent_slug ?? payload.agentSlug;
    if (!rawId && !rawSlug) return;
    const matched = knights.find(
      (k) =>
        (rawId && (k.id === rawId || k.slug === rawId)) ||
        (rawSlug && (k.slug === rawSlug || k.id === rawSlug)),
    );
    const resolvedId = matched?.id ?? rawId ?? rawSlug ?? null;
    if (!resolvedId) return;
    setCastingKnightId(resolvedId);
    const timer = setTimeout(() => {
      setCastingKnightId((prev) => (prev === resolvedId ? null : prev));
    }, 2400);
    return () => clearTimeout(timer);
  }, [liveCastQuery.data]);

  const {
    handleDeployKnightToZone,
    handleChangeSkillPolicy,
    handleDispatchKnight,
    handleForgeSubmit,
    handleDeleteKnight,
    handleAddTrigger,
    handleDeleteTrigger,
  } = createKnightActions({
    queryClient,
    rawKnights,
    selectedKnight,
    forgeMode,
    setSelectedKnightId,
    setSelectedRunId,
    setCastingKnightId,
    setRedeployBusyId,
    setForgeOpen,
    setStatusMessage,
    setIsSavingPolicy,
    setIsDispatching,
    setIsSubmittingForge,
    setLocalKnightsOverlay,
    setLocalKnightPatches,
    setDeletedKnightIds,
    setLocalRunsOverlay,
  });

  const activeCount = knights.filter(
    (k) => k.zone !== 'standby_barracks' && !k.isPaused,
  ).length;
  const barracksCount = knights.length - activeCount;

  return {
    selectedKnightId,
    setSelectedKnightId,
    selectedRunId,
    setSelectedRunId,
    castingKnightId,
    redeployBusyId,
    forgeOpen,
    setForgeOpen,
    forgeMode,
    setForgeMode,
    statusMessage,
    setStatusMessage,
    isSavingPolicy,
    isDispatching,
    isSubmittingForge,
    agentsQuery,
    queueQuery,
    runsQuery,
    runDetailQuery,
    triggersQuery,
    liveCastQuery,
    rawKnights,
    allRuns,
    knights,
    selectedKnight,
    activeRunId,
    selectedRun,
    activeCount,
    barracksCount,
    handleDeployKnightToZone,
    handleChangeSkillPolicy,
    handleDispatchKnight,
    handleForgeSubmit,
    handleDeleteKnight,
    handleAddTrigger,
    handleDeleteTrigger,
  };
}

export type KnightsData = ReturnType<typeof useKnightsData>;
