import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createHermesSession,
  describeApiError,
  getHermesGatewayHealth,
  getHermesSession,
  getVaultNote,
  listAgentProfiles,
  listHermesSessions,
  listMcpApprovals,
  listMcpUndoActions,
  listVaultNotes,
  type DistillVaultResponseDto,
  type McpUndoActionDto,
  type PendingMcpApprovalDto,
} from '../api';
import { newHermesSessionKey, parseComposerDraft, readSessionMessages } from '../hermesModel';
import { readSessionParamFromUrl, syncSessionParamToUrl } from '../sessionUrl';
import { useAppStore } from '../../../shared/store/appStore';
import { useHermesChat } from './useHermesChat';

/**
 * State, queries and derived data of the Hermes workspace (`/hermes`): workspace / inspector /
 * MCP-card UI state, the `?session=` deep link, session + gateway + agents + MCP + Vault queries,
 * the live chat turn, merged undo/approval entries and the Cmd+Shift+O new-session shortcut.
 */
export function useHermesData() {
  const queryClient = useQueryClient();
  const activeSessionKey = useAppStore((s) => s.activeSessionKey);
  const setActiveSessionKey = useAppStore((s) => s.setActiveSessionKey);

  // Local workspace UI states
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [selectedProfileSlug, setSelectedProfileSlug] = useState('default');
  const [selectedModel, setSelectedModel] = useState('hermes-3-llama-3.1-70b');
  const [draft, setDraft] = useState('');
  const [highLevelOverrides, setHighLevelOverrides] = useState<Record<string, boolean>>({});
  const [inspectorOpen, setInspectorOpen] = useState(true);

  // Inspector states
  const [vaultQuery, setVaultQuery] = useState('');
  const [selectedNotePath, setSelectedNotePath] = useState<string | null>(null);
  const [distillPending, setDistillPending] = useState(false);
  const [distillError, setDistillError] = useState<string | null>(null);
  const [lastDistilled, setLastDistilled] = useState<DistillVaultResponseDto | null>(null);

  // Undo & Approval per-item states
  const [busyUndoId, setBusyUndoId] = useState<string | null>(null);
  const [localUndoneIds, setLocalUndoneIds] = useState<Record<string, boolean>>({});
  const [undoErrors, setUndoErrors] = useState<Record<string, string>>({});
  const [undoNotes, setUndoNotes] = useState<Record<string, string>>({});
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [localApprovalStatus, setLocalApprovalStatus] = useState<
    Record<string, 'pending' | 'approved' | 'rejected'>
  >({});
  const [approvalErrors, setApprovalErrors] = useState<Record<string, string>>({});

  // Read `?session=<key>` on mount and popstate (F25-R03, F25-R18)
  useEffect(() => {
    const initialParam = readSessionParamFromUrl();
    if (initialParam && initialParam !== useAppStore.getState().activeSessionKey) {
      setActiveSessionKey(initialParam);
    }
    const handlePopState = () => {
      const nextParam = readSessionParamFromUrl();
      if (nextParam && nextParam !== useAppStore.getState().activeSessionKey) {
        setActiveSessionKey(nextParam);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [setActiveSessionKey]);

  const selectSession = useCallback(
    (nextKey: string) => {
      setActiveSessionKey(nextKey);
      syncSessionParamToUrl(nextKey);
    },
    [setActiveSessionKey],
  );

  // Queries
  const { data: sessions = [] } = useQuery({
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

  const { data: sessionDetail } = useQuery({
    queryKey: ['hermes-session', activeSessionKey],
    queryFn: async () => {
      try {
        return await getHermesSession(activeSessionKey);
      } catch {
        return null;
      }
    },
    enabled: Boolean(activeSessionKey),
  });

  const { data: gatewayHealth } = useQuery({
    queryKey: ['hermes-health'],
    queryFn: async () => {
      try {
        return await getHermesGatewayHealth();
      } catch {
        return { status: 'degraded', hermes_gateway: 'offline_mock' as const };
      }
    },
  });

  const { data: agents = [] } = useQuery({
    queryKey: ['agents'],
    queryFn: async () => {
      try {
        return await listAgentProfiles();
      } catch {
        return [];
      }
    },
  });

  const { data: serverApprovals = [] } = useQuery({
    queryKey: ['mcp-approvals', activeSessionKey],
    queryFn: async () => {
      try {
        return await listMcpApprovals({ sessionKey: activeSessionKey });
      } catch {
        return [];
      }
    },
    enabled: Boolean(activeSessionKey),
  });

  const { data: serverUndos = [] } = useQuery({
    queryKey: ['mcp-undo', activeSessionKey],
    queryFn: async () => {
      try {
        return await listMcpUndoActions(activeSessionKey);
      } catch {
        return [];
      }
    },
    enabled: Boolean(activeSessionKey),
  });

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

  // Chat state machine hook
  const { turn, lastCompleted, isBusy, send, stop } = useHermesChat(activeSessionKey);
  const isStreaming = turn?.phase === 'waiting' || turn?.phase === 'streaming';

  // Messages normalized from active session
  const activeSessionSummary = useMemo(
    () =>
      sessionDetail ?? sessions.find((s) => s.session_key === activeSessionKey) ?? null,
    [sessionDetail, sessions, activeSessionKey],
  );

  const messages = useMemo(
    () => readSessionMessages(activeSessionSummary),
    [activeSessionSummary],
  );

  // Sync profile_slug from session when switching sessions
  useEffect(() => {
    if (activeSessionSummary?.profile_slug) {
      setSelectedProfileSlug(activeSessionSummary.profile_slug);
    }
  }, [activeSessionSummary?.profile_slug]);

  // Sticky high_level_mode resolution (default true on /hermes per 04:32 & M4A HermesPage baseline)
  const highLevelMode = useMemo(() => {
    if (activeSessionKey in highLevelOverrides) {
      return highLevelOverrides[activeSessionKey]!;
    }
    if (typeof activeSessionSummary?.high_level_mode === 'boolean') {
      return activeSessionSummary.high_level_mode;
    }
    return true;
  }, [activeSessionKey, highLevelOverrides, activeSessionSummary?.high_level_mode]);

  const parsedDraft = useMemo(() => parseComposerDraft(draft), [draft]);

  // Merge server undo entries with live SSE undo events
  const mergedUndoEntries = useMemo<Array<McpUndoActionDto & { undone?: boolean }>>(() => {
    const byId = new Map<string, McpUndoActionDto & { undone?: boolean }>();
    for (const u of serverUndos) {
      byId.set(u.id, {
        ...u,
        undone: Boolean(u.undone_at || localUndoneIds[u.id]),
      });
    }
    const streamUndos = [
      ...(turn?.undoEvents ?? []),
      ...(lastCompleted?.undoEvents ?? []),
    ];
    for (const ev of streamUndos) {
      if (!byId.has(ev.undoId)) {
        byId.set(ev.undoId, {
          id: ev.undoId,
          session_key: activeSessionKey,
          tool_name: ev.toolName,
          undo_kind: 'inverse',
          undo_payload: {},
          entity_table: ev.entityTable,
          entity_id: ev.entityId,
          expires_at: ev.expiresAt ?? new Date(Date.now() + 15 * 60_000).toISOString(),
          undone_at: localUndoneIds[ev.undoId] ? new Date().toISOString() : null,
          created_at: new Date().toISOString(),
          undone: Boolean(localUndoneIds[ev.undoId]),
        });
      }
    }
    return [...byId.values()];
  }, [serverUndos, turn?.undoEvents, lastCompleted?.undoEvents, localUndoneIds, activeSessionKey]);

  // Merge server approval entries with live SSE approval events
  const mergedApprovals = useMemo<PendingMcpApprovalDto[]>(() => {
    const byId = new Map<string, PendingMcpApprovalDto>();
    for (const a of serverApprovals) {
      byId.set(a.id, {
        ...a,
        status: localApprovalStatus[a.id] ?? a.status,
      });
    }
    const streamApprovals = [
      ...(turn?.approvalEvents ?? []),
      ...(lastCompleted?.approvalEvents ?? []),
    ];
    for (const ev of streamApprovals) {
      if (!byId.has(ev.approvalId)) {
        const mappedStatus =
          localApprovalStatus[ev.approvalId] ??
          (ev.status === 'approved' || ev.status === 'rejected' ? ev.status : 'pending');
        byId.set(ev.approvalId, {
          id: ev.approvalId,
          session_key: activeSessionKey,
          tool_name: ev.toolName,
          payload_json: ev.payloadJson ?? {},
          status: mappedStatus,
          created_at: new Date().toISOString(),
        });
      }
    }
    return [...byId.values()];
  }, [
    serverApprovals,
    turn?.approvalEvents,
    lastCompleted?.approvalEvents,
    localApprovalStatus,
    activeSessionKey,
  ]);

  // Create a new session (button or Cmd+Shift+O)
  const handleCreateNewSession = useCallback(async () => {
    const freshKey = newHermesSessionKey();
    selectSession(freshKey);
    setDraft('');
    try {
      await createHermesSession({
        session_key: freshKey,
        title: 'New Hermes Session',
        origin: 'hermes_view',
        high_level_mode: true,
        profile_slug: selectedProfileSlug === 'default' ? null : selectedProfileSlug,
      });
      await queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', freshKey] });
    } catch {
      // Session will also be upserted on first chat turn if offline
    }
  }, [queryClient, selectSession, selectedProfileSlug]);

  // Cmd+Shift+O / Ctrl+Shift+O keyboard shortcut for New Session (04:20, F25-R18)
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

  const gatewayMode =
    turn?.gatewayMode ??
    lastCompleted?.gatewayMode ??
    gatewayHealth?.hermes_gateway ??
    'offline_mock';
  const isGatewayOnline = gatewayMode === 'online';

  const orbVisible = highLevelMode || Boolean(turn?.orbActive);
  const latestThinkingText =
    turn?.thinkingText ||
    lastCompleted?.thinkingText ||
    messages[messages.length - 1]?.thinking ||
    '';
  const latestToolCalls =
    turn?.toolCalls && turn.toolCalls.length > 0
      ? turn.toolCalls
      : lastCompleted?.toolCalls && lastCompleted.toolCalls.length > 0
        ? lastCompleted.toolCalls
        : messages[messages.length - 1]?.toolCalls ?? [];

  return {
    queryClient,
    activeSessionKey,
    searchQuery,
    setSearchQuery,
    showArchived,
    setShowArchived,
    selectedProfileSlug,
    setSelectedProfileSlug,
    selectedModel,
    setSelectedModel,
    draft,
    setDraft,
    setHighLevelOverrides,
    inspectorOpen,
    setInspectorOpen,
    vaultQuery,
    setVaultQuery,
    selectedNotePath,
    setSelectedNotePath,
    distillPending,
    setDistillPending,
    distillError,
    setDistillError,
    lastDistilled,
    setLastDistilled,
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
    selectSession,
    sessions,
    agents,
    vaultNotes,
    selectedNote,
    noteLoading,
    noteError,
    turn,
    lastCompleted,
    isBusy,
    send,
    stop,
    isStreaming,
    activeSessionSummary,
    messages,
    highLevelMode,
    parsedDraft,
    mergedUndoEntries,
    mergedApprovals,
    handleCreateNewSession,
    gatewayMode,
    isGatewayOnline,
    orbVisible,
    latestThinkingText,
    latestToolCalls,
  };
}

export type HermesData = ReturnType<typeof useHermesData>;
