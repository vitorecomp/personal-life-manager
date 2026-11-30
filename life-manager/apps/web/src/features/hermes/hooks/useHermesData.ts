import { useCallback, useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePrivacyMask } from '@hermes/ui';
import {
  createGatewaySession,
  describeApiError,
  getGatewaySession,
  getHermesGatewayHealth,
  getHermesSession,
  getVaultNote,
  listGatewaySessionMessages,
  listGatewaySessions,
  listHermesSessions,
  listMcpApprovals,
  listMcpUndoActions,
  listVaultNotes,
  type DistillVaultResponseDto,
  type GatewaySessionView,
  type McpUndoActionDto,
  type PendingMcpApprovalDto,
} from '../api';
import {
  filterableSources,
  gatewayViewsToHermesViews,
  matchesGatewaySearch,
  readGatewayMessages,
  sortLegacySessions,
  turnToolCalls,
} from '../gatewayModel';
import { parseComposerDraft, readSessionMessages } from '../hermesModel';
import { readSelectionParams, syncSelectionToUrl, type HermesSelection } from '../sessionUrl';
import { gatewayMessagesKey, gatewaySessionKey, useGatewayChat } from './useGatewayChat';

const GATEWAY_PAGE_SIZE = 100;
/** "ACTIVE" filter window. */
export const ACTIVE_WINDOW_MINUTES = 60;

function selectionFromParams(): { selection: HermesSelection | null; verify: string | null } {
  const params = readSelectionParams();
  if (params.legacy) return { selection: { kind: 'legacy', id: params.legacy }, verify: null };
  if (params.session) return { selection: { kind: 'gateway', id: params.session }, verify: params.session };
  return { selection: null, verify: null };
}

function isUndoLive(u: McpUndoActionDto, nowMs: number): boolean {
  if (u.undone_at) return false;
  const exp = u.expires_at ? Date.parse(u.expires_at) : Number.NaN;
  return Number.isNaN(exp) || exp > nowMs;
}

/**
 * State, queries and derived data of the Hermes workspace (`/hermes`): the selection (a gateway
 * session, a read-only legacy session, or a fresh chat), the deep link, the gateway session list
 * (source / active / archived filters, client-side search), the legacy archive, the transcript,
 * the live streaming turn, MCP approvals / undo, the Vault inspector and Cmd+Shift+O.
 */
export function useHermesData() {
  const queryClient = useQueryClient();
  const { isMasked } = usePrivacyMask();

  // Selection & deep link -----------------------------------------------------
  const [initial] = useState(selectionFromParams);
  const [selection, setSelection] = useState<HermesSelection | null>(initial.selection);
  /** A `?session=` id to confirm with the gateway; unknown ids are retried as legacy keys. */
  const [verifyId, setVerifyId] = useState<string | null>(initial.verify);

  const select = useCallback((next: HermesSelection | null) => {
    setSelection(next);
    setVerifyId(null);
    syncSelectionToUrl(next);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const next = selectionFromParams();
      setSelection(next.selection);
      setVerifyId(next.verify);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Rail UI state ---------------------------------------------------------------
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const [activeOnly, setActiveOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [railError, setRailError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Workspace UI state ------------------------------------------------------------
  const [draft, setDraft] = useState('');
  const [orbOn, setOrbOn] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);

  // Inspector state
  const [vaultQuery, setVaultQuery] = useState('');
  const [selectedNotePath, setSelectedNotePath] = useState<string | null>(null);
  const [distillPending, setDistillPending] = useState(false);
  const [distillError, setDistillError] = useState<string | null>(null);
  const [lastDistilled, setLastDistilled] = useState<DistillVaultResponseDto | null>(null);

  // Undo & approval per-item state
  const [busyUndoId, setBusyUndoId] = useState<string | null>(null);
  const [localUndoneIds, setLocalUndoneIds] = useState<Record<string, boolean>>({});
  const [undoErrors, setUndoErrors] = useState<Record<string, string>>({});
  const [undoNotes, setUndoNotes] = useState<Record<string, string>>({});
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [localApprovalStatus, setLocalApprovalStatus] = useState<
    Record<string, 'pending' | 'approved' | 'rejected'>
  >({});
  const [approvalErrors, setApprovalErrors] = useState<Record<string, string>>({});

  // Gateway session list ----------------------------------------------------------
  const gatewayList = useInfiniteQuery({
    queryKey: ['hermes-gateway-sessions', { source: sourceFilter, activeOnly, showArchived }],
    queryFn: ({ pageParam }) =>
      listGatewaySessions({
        source: sourceFilter,
        activeMinutes: activeOnly ? ACTIVE_WINDOW_MINUTES : null,
        includeArchived: showArchived,
        limit: GATEWAY_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.has_more ? last.offset + last.limit : undefined),
  });

  const gatewaySessions = useMemo<GatewaySessionView[]>(() => {
    const seen = new Set<string>();
    const out: GatewaySessionView[] = [];
    for (const page of gatewayList.data?.pages ?? []) {
      for (const s of page.data) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        out.push(s);
      }
    }
    return out;
  }, [gatewayList.data]);

  const firstPage = gatewayList.data?.pages[0];
  const gatewayListOnline = firstPage ? firstPage.gateway_online : null;
  const gatewayListError = gatewayList.error
    ? describeApiError(gatewayList.error, 'Gateway sessions unavailable')
    : firstPage && !firstPage.gateway_online
      ? firstPage.error || 'Hermes gateway unreachable'
      : null;

  // Sources seen across every filter, so the chips don't shrink to the selected one.
  const [seenSources, setSeenSources] = useState<string[]>([]);
  useEffect(() => {
    const fresh = gatewaySessions
      .map((s) => (s.source ?? '').trim())
      .filter((s) => s && !seenSources.includes(s));
    if (fresh.length > 0) setSeenSources((prev) => [...new Set([...prev, ...fresh])]);
  }, [gatewaySessions, seenSources]);
  const sources = useMemo(() => filterableSources(seenSources), [seenSources]);

  const visibleGatewaySessions = useMemo(
    () => gatewaySessions.filter((s) => matchesGatewaySearch(s, searchQuery)),
    [gatewaySessions, searchQuery],
  );

  // Legacy archive (read-only) ------------------------------------------------------
  const { data: legacySessionsRaw = [] } = useQuery({
    queryKey: ['hermes-sessions', { q: searchQuery.trim(), archived: showArchived }],
    queryFn: async () => {
      try {
        return await listHermesSessions({
          q: searchQuery.trim() || undefined,
          archived: showArchived ? undefined : false,
        });
      } catch {
        return [];
      }
    },
  });
  const legacySessions = useMemo(() => sortLegacySessions(legacySessionsRaw), [legacySessionsRaw]);

  // Health ---------------------------------------------------------------------------
  const { data: gatewayHealth } = useQuery({
    queryKey: ['hermes-health'],
    queryFn: async () => {
      try {
        return await getHermesGatewayHealth();
      } catch {
        return { status: 'degraded', hermes_gateway: 'offline' };
      }
    },
  });
  const gatewayMode =
    gatewayListOnline === false
      ? 'offline'
      : gatewayListOnline === true || gatewayHealth?.hermes_gateway === 'online'
        ? 'online'
        : (gatewayHealth?.hermes_gateway ?? 'unknown');
  const isGatewayOnline = gatewayMode === 'online';

  // Active gateway session ---------------------------------------------------------------
  const activeGatewayId = selection?.kind === 'gateway' ? selection.id : null;
  const activeLegacyKey = selection?.kind === 'legacy' ? selection.id : null;

  const gatewayDetail = useQuery({
    queryKey: gatewaySessionKey(activeGatewayId ?? ''),
    queryFn: () => getGatewaySession(activeGatewayId!),
    enabled: Boolean(activeGatewayId),
    retry: false,
  });

  const gatewayMessagesQuery = useQuery({
    queryKey: gatewayMessagesKey(activeGatewayId ?? ''),
    queryFn: () => listGatewaySessionMessages(activeGatewayId!),
    enabled: Boolean(activeGatewayId),
    retry: false,
  });

  // A `?session=` the gateway can't open (unknown id, or gateway down): an old link to a legacy
  // session when the archive has that key; otherwise the gateway error stays on screen.
  useEffect(() => {
    if (!verifyId || verifyId !== activeGatewayId) return;
    if (gatewayDetail.isSuccess) {
      setVerifyId(null);
      return;
    }
    if (!gatewayDetail.isError) return;
    let cancelled = false;
    void getHermesSession(verifyId)
      .then((legacy) => {
        if (cancelled) return;
        if (legacy) select({ kind: 'legacy', id: verifyId });
        else setVerifyId(null);
      })
      .catch(() => {
        if (!cancelled) setVerifyId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [verifyId, activeGatewayId, gatewayDetail.isSuccess, gatewayDetail.isError, select]);

  const activeGatewaySession = useMemo<GatewaySessionView | null>(
    () =>
      activeGatewayId
        ? gatewayDetail.data ?? gatewaySessions.find((s) => s.id === activeGatewayId) ?? null
        : null,
    [activeGatewayId, gatewayDetail.data, gatewaySessions],
  );

  const gatewaySessionError =
    activeGatewayId && !verifyId && (gatewayDetail.error || gatewayMessagesQuery.error)
      ? describeApiError(gatewayMessagesQuery.error ?? gatewayDetail.error, 'Session unavailable')
      : null;

  // Active legacy session -----------------------------------------------------------------------
  const { data: legacyDetail } = useQuery({
    queryKey: ['hermes-session', activeLegacyKey],
    queryFn: async () => {
      try {
        return await getHermesSession(activeLegacyKey!);
      } catch {
        return null;
      }
    },
    enabled: Boolean(activeLegacyKey),
  });
  const activeLegacySession = activeLegacyKey
    ? legacyDetail ?? legacySessions.find((s) => s.session_key === activeLegacyKey) ?? null
    : null;
  const legacyMessages = useMemo(
    () => (activeLegacyKey ? readSessionMessages(activeLegacySession) : []),
    [activeLegacyKey, activeLegacySession],
  );

  // Chat --------------------------------------------------------------------------------------
  const chat = useGatewayChat(activeGatewayId);
  const turn = chat.turn;
  const isStreaming = turn?.phase === 'waiting' || turn?.phase === 'streaming';

  const allGatewayMessages = useMemo(
    () => readGatewayMessages(gatewayMessagesQuery.data ?? []),
    [gatewayMessagesQuery.data],
  );
  // While a turn is shown, rows stored after it was sent are its own: show them once, as the turn.
  const gatewayMessages = useMemo(
    () => (turn ? allGatewayMessages.slice(0, turn.baselineCount) : allGatewayMessages),
    [allGatewayMessages, turn],
  );

  /** The transcript in the Inspector / Distill shape. */
  const inspectorMessages = useMemo(
    () => (activeLegacyKey ? legacyMessages : gatewayViewsToHermesViews(gatewayMessages)),
    [activeLegacyKey, legacyMessages, gatewayMessages],
  );

  // MCP approvals & undo (gateway tool calls carry no session id: all pending ones) ---------------
  const mcpEnabled = selection?.kind !== 'legacy';
  const { data: serverApprovals = [] } = useQuery({
    queryKey: ['mcp-approvals', 'pending'],
    queryFn: async () => {
      try {
        return await listMcpApprovals({ status: 'pending' });
      } catch {
        return [];
      }
    },
    enabled: mcpEnabled,
  });
  const { data: serverUndos = [] } = useQuery({
    queryKey: ['mcp-undo', 'live'],
    queryFn: async () => {
      try {
        return (await listMcpUndoActions()).filter((u) => isUndoLive(u, Date.now()));
      } catch {
        return [];
      }
    },
    enabled: mcpEnabled,
  });

  const mergedUndoEntries = useMemo<Array<McpUndoActionDto & { undone?: boolean }>>(
    () =>
      mcpEnabled
        ? serverUndos.map((u) => ({ ...u, undone: Boolean(u.undone_at || localUndoneIds[u.id]) }))
        : [],
    [mcpEnabled, serverUndos, localUndoneIds],
  );
  const mergedApprovals = useMemo<PendingMcpApprovalDto[]>(
    () =>
      mcpEnabled
        ? serverApprovals.map((a) => ({ ...a, status: localApprovalStatus[a.id] ?? a.status }))
        : [],
    [mcpEnabled, serverApprovals, localApprovalStatus],
  );

  // Vault ------------------------------------------------------------------------------------
  const { data: vaultNotes = [] } = useQuery({
    queryKey: ['vault-notes', vaultQuery.trim()],
    queryFn: async () => {
      try {
        return await listVaultNotes({ q: vaultQuery.trim() || undefined, limit: 25 });
      } catch {
        return [];
      }
    },
  });
  const {
    data: selectedNote,
    isLoading: noteLoading,
    error: selectedNoteErrorObj,
  } = useQuery({
    queryKey: ['vault-note', selectedNotePath],
    queryFn: () => getVaultNote(selectedNotePath!),
    enabled: Boolean(selectedNotePath),
    retry: false,
  });
  const noteError = selectedNoteErrorObj
    ? describeApiError(selectedNoteErrorObj, 'Unable to read Vault note')
    : null;

  const parsedDraft = useMemo(() => parseComposerDraft(draft), [draft]);

  // New chat (button or Cmd+Shift+O) -------------------------------------------------------------
  const createSession = useCallback(async (): Promise<GatewaySessionView | null> => {
    setRailError(null);
    setCreating(true);
    try {
      const created = await createGatewaySession({ origin: 'hermes_view' });
      queryClient.setQueryData(gatewaySessionKey(created.id), created);
      queryClient.setQueryData(gatewayMessagesKey(created.id), []);
      select({ kind: 'gateway', id: created.id });
      void queryClient.invalidateQueries({ queryKey: ['hermes-gateway-sessions'] });
      return created;
    } catch (err) {
      setRailError(describeApiError(err, 'Could not create a gateway session'));
      return null;
    } finally {
      setCreating(false);
    }
  }, [queryClient, select]);

  const handleCreateNewSession = useCallback(async () => {
    setDraft('');
    await createSession();
  }, [createSession]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void handleCreateNewSession();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleCreateNewSession]);

  // Thinking Orb inputs ---------------------------------------------------------------------------
  const orbTurn = turn ?? chat.lastCompleted;
  const latestThinkingText = activeLegacyKey
    ? legacyMessages[legacyMessages.length - 1]?.thinking ?? ''
    : orbTurn?.reasoning || '';
  const latestToolCalls = activeLegacyKey
    ? legacyMessages[legacyMessages.length - 1]?.toolCalls ?? []
    : turnToolCalls(orbTurn);

  const activeTitle = activeGatewaySession?.title || activeLegacySession?.title || '';

  return {
    queryClient,
    isMasked,
    // selection
    selection,
    select,
    activeGatewayId,
    activeLegacyKey,
    activeGatewaySession,
    activeLegacySession,
    activeTitle,
    gatewaySessionError,
    resolvingLink: Boolean(verifyId && verifyId === activeGatewayId && !gatewayDetail.isSuccess),
    // rail
    searchQuery,
    setSearchQuery,
    sourceFilter,
    setSourceFilter,
    sources,
    activeOnly,
    setActiveOnly,
    showArchived,
    setShowArchived,
    legacyOpen,
    setLegacyOpen,
    railError,
    setRailError,
    creating,
    gatewaySessions: visibleGatewaySessions,
    gatewayListLoading: gatewayList.isLoading,
    gatewayListError,
    hasMoreSessions: Boolean(gatewayList.hasNextPage),
    loadMoreSessions: () => void gatewayList.fetchNextPage(),
    loadingMoreSessions: gatewayList.isFetchingNextPage,
    legacySessions,
    gatewayMode,
    isGatewayOnline,
    // transcript & chat
    gatewayMessages,
    gatewayMessagesLoading: gatewayMessagesQuery.isLoading,
    legacyMessages,
    inspectorMessages,
    turn,
    lastCompleted: chat.lastCompleted,
    isBusy: chat.isBusy,
    send: chat.send,
    stop: chat.stop,
    isStreaming,
    createSession,
    handleCreateNewSession,
    draft,
    setDraft,
    parsedDraft,
    orbVisible: orbOn,
    setOrbOn,
    latestThinkingText,
    latestToolCalls,
    // MCP
    mergedUndoEntries,
    mergedApprovals,
    busyUndoId,
    setBusyUndoId,
    setLocalUndoneIds,
    undoErrors,
    setUndoErrors,
    undoNotes,
    setUndoNotes,
    busyApprovalId,
    setBusyApprovalId,
    setLocalApprovalStatus,
    approvalErrors,
    setApprovalErrors,
    // inspector
    inspectorOpen,
    setInspectorOpen,
    vaultQuery,
    setVaultQuery,
    selectedNotePath,
    setSelectedNotePath,
    vaultNotes,
    selectedNote,
    noteLoading,
    noteError,
    distillPending,
    setDistillPending,
    distillError,
    setDistillError,
    lastDistilled,
    setLastDistilled,
  };
}

export type HermesData = ReturnType<typeof useHermesData>;
