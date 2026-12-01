import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CompanionStage,
  type CompanionApprovalRequest,
  type CompanionChatMessage,
  type CompanionUndoAction,
} from '@hermes/ui';
import { apiGet, apiPost, unwrapList, UUID_RE } from '../../shared/api/http';
import { subscribeToEventStream } from '../../shared/api/useEventStream';
import { streamHermesChat } from '../hermes';
import { dismissCompanionNudge } from './api';
import { COMPANION_NUDGES_QUERY_KEY, useCompanionNudges } from './useCompanionNudges';
import type { HermesSessionRecord, McpUndoRecord, PendingApprovalRecord } from '../hermes';
import { useAppStore } from '../../shared/store/appStore';
import { CompanionAvatarStage } from './avatar/CompanionAvatarStage';
import { COMPANION_MESH_AVATAR_SRC } from './avatar/meshAvatarSource';
import { hasUrgentSignal, isTaskCompletionEvent } from './companionMood';
import { useCompanionMood, useNewIds, usePrefersReducedMotion } from './useCompanionMood';

export interface FrierenCompanionControllerProps {
  pathname: string;
  dbOnline?: boolean;
  gatewayMode?: 'online' | 'offline_mock';
  onNavigate: (to: string) => void;
  /**
   * Only the `Cmd+J` popover lives here; the header ledge is the top-bar game
   * (`CompanionGameLane`).
   */
  mode: 'popover';
}

interface ScopedCompanionMessage extends CompanionChatMessage {
  sessionKey: string;
  isOptimisticTurn?: boolean;
}

export function FrierenCompanionController({
  pathname,
  dbOnline = true,
  gatewayMode = 'online',
  onNavigate,
}: FrierenCompanionControllerProps) {
  const queryClient = useQueryClient();
  const companionOpen = useAppStore((s) => s.companionOpen);
  const setCompanionOpen = useAppStore((s) => s.setCompanionOpen);
  const activeSessionKey = useAppStore((s) => s.activeSessionKey);
  const setActiveSessionKey = useAppStore((s) => s.setActiveSessionKey);
  const activeDashboardId = useAppStore((s) => s.activeDashboardId);
  const selectedEntityId = useAppStore((s) => s.selectedEntityId);
  const selectedEntityLabel = useAppStore((s) => s.selectedEntityLabel);
  const setAssistantStreaming = useAppStore((s) => s.setAssistantStreaming);

  const [localMessages, setLocalMessages] = useState<ScopedCompanionMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const optimisticSeqRef = useRef(0);

  // Clear local optimistic messages immediately when activeSessionKey changes
  useEffect(() => {
    setLocalMessages([]);
  }, [activeSessionKey]);

  // Escape key closes the popover cleanly (Cmd+J / Ctrl+J is handled by CompanionStage mode="popover")
  useEffect(() => {
    if (!companionOpen) return undefined;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setCompanionOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [companionOpen, setCompanionOpen]);

  // Discover latest session from /api/hermes/sessions so API-initiated Frieren sessions are synced
  useQuery({
    queryKey: ['hermes-sessions-sync'],
    queryFn: async () => {
      try {
        const res = await apiGet<any>('/api/hermes/sessions');
        const list = unwrapList<HermesSessionRecord>(res, ['sessions']);
        if (list.length > 0 && list[0]?.session_key) {
          const cur = useAppStore.getState();
          const storedExplicit =
            typeof window !== 'undefined'
              ? window.localStorage.getItem('hermes-active-session-key')
              : null;
          if (
            cur.activeSessionKey === 'hermes-primary-session' &&
            !cur.isAssistantStreaming &&
            !storedExplicit
          ) {
            setActiveSessionKey(list[0].session_key);
          }
        }
        return list;
      } catch {
        return [];
      }
    },
  });

  // Load current session history
  const { data: sessionDetail } = useQuery({
    queryKey: ['hermes-session', activeSessionKey],
    queryFn: async () => {
      try {
        const res = await apiGet<any>(
          `/api/hermes/sessions/${encodeURIComponent(activeSessionKey)}`,
        );
        return (res?.data ?? res) as HermesSessionRecord | null;
      } catch {
        return null;
      }
    },
    enabled: Boolean(activeSessionKey),
  });

  // Proactive nudges
  const nudges = useCompanionNudges();

  // Pending Tier 3 MCP approvals
  const { data: approvalsData } = useQuery({
    queryKey: ['mcp-approvals'],
    queryFn: async () => {
      try {
        const res = await apiGet<any>('/api/mcp/approvals');
        return unwrapList<PendingApprovalRecord>(res, ['approvals']);
      } catch {
        return [];
      }
    },
  });

  const rawApprovals = approvalsData ?? [];

  // Tier 2 MCP Undo actions
  const { data: undosData } = useQuery({
    queryKey: ['mcp-undo'],
    queryFn: async () => {
      try {
        const res = await apiGet<any>('/api/mcp/undo');
        return unwrapList<McpUndoRecord>(res, ['undo_actions', 'undos', 'actions']);
      } catch {
        return [];
      }
    },
  });

  const rawUndos = undosData ?? [];

  // The stage's avatar reacts to what the popup already knows (see companionMood.ts).
  const reducedMotion = usePrefersReducedMotion();
  const pendingApprovalCount = (approvalsData ?? []).filter(
    (a) => String(a.status || 'pending').toLowerCase() === 'pending',
  ).length;
  const urgent = useMemo(
    () => hasUrgentSignal(nudges, pendingApprovalCount),
    [nudges, pendingApprovalCount],
  );
  const { mood, actions: moodActions } = useCompanionMood({
    active: companionOpen,
    urgent,
    reducedMotion,
  });
  const companionOpenRef = useRef(companionOpen);
  companionOpenRef.current = companionOpen;

  // Opening the popup is an interaction (she wakes up).
  useEffect(() => {
    if (companionOpen) moodActions.interact();
  }, [companionOpen, moodActions]);

  // Happy: a task marked done anywhere (the SSE stream's task_mutated with status done).
  useEffect(
    () =>
      subscribeToEventStream((type, data) => {
        if (companionOpenRef.current && isTaskCompletionEvent(type, data)) moodActions.celebrate();
      }),
    [moodActions],
  );

  // Happy: a Tier-2 MCP write succeeded (a new undo card). Surprised: a new approval card.
  useNewIds(
    undosData?.map((u) => String(u?.undo_id ?? u?.id)),
    () => {
      if (companionOpenRef.current) moodActions.celebrate();
    },
  );
  useNewIds(
    approvalsData
      ?.filter((a) => String(a.status || 'pending').toLowerCase() === 'pending')
      .map((a) => String(a.id)),
    () => {
      if (companionOpenRef.current) moodActions.surprise();
    },
  );

  const dismissNudgeMutation = useMutation({
    mutationFn: async (nudgeId: string) => dismissCompanionNudge(nudgeId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: COMPANION_NUDGES_QUERY_KEY });
    },
  });

  const undoMutation = useMutation({
    mutationFn: async (undoId: string) =>
      apiPost(`/api/mcp/undo/${encodeURIComponent(undoId)}`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async ({
      id,
      payloadJson,
    }: {
      id: string;
      payloadJson?: Record<string, unknown> | string;
    }) =>
      apiPost(`/api/mcp/approvals/${encodeURIComponent(id)}/approve`, {
        payload_json: payloadJson,
      }),
    onSuccess: () => {
      moodActions.celebrate();
      queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
      queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async (id: string) =>
      apiPost(`/api/mcp/approvals/${encodeURIComponent(id)}/reject`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
    },
  });

  const pendingApprovals: CompanionApprovalRequest[] = rawApprovals
    .filter((a) => String(a.status || 'pending').toLowerCase() === 'pending')
    .map((a) => ({
      id: String(a.id),
      toolName: String(a.tool_name || 'mcp_tool'),
      summary: `Pending Tier-3 approval for ${a.tool_name}`,
      payloadJson: a.payload_json ?? {},
      status: 'pending',
    }));

  const nowMs = Date.now();
  const undoActions: CompanionUndoAction[] = rawUndos
    .filter((u) => {
      if (!u || u.reverted) return false;
      if (u.undone_at != null && String(u.undone_at).trim() !== '') return false;
      if (u.expires_at) {
        const expMs = Date.parse(String(u.expires_at));
        if (!Number.isNaN(expMs) && expMs <= nowMs) return false;
      }
      return true;
    })
    .map((u) => ({
      undoId: String(u.undo_id ?? u.id),
      toolName: String(u.tool_name || 'mcp_action'),
      summary: `${u.entity_table || 'entity'} modified`,
      undone: false,
    }));

  const serverMessages: CompanionChatMessage[] = (
    sessionDetail?.messages ??
    sessionDetail?.messages_json ??
    []
  ).map((m, idx) => ({
    id: String(m.id ?? `srv-${idx}`),
    role: m.role || 'assistant',
    content: String(m.content || ''),
    thinkingText: m.thinking,
  }));

  const scopedLocalMessages = localMessages
    .filter((m) => m.sessionKey === activeSessionKey)
    .filter((m) => {
      if (m.isStreaming || m.isOptimisticTurn) return true;
      return !serverMessages.some(
        (srv) => srv.role === m.role && srv.content.trim() === m.content.trim(),
      );
    });

  const combinedMessages: CompanionChatMessage[] =
    scopedLocalMessages.length > 0 ? [...serverMessages, ...scopedLocalMessages] : serverMessages;

  // What her mouth follows: the answer streaming in this session (not the '...' placeholder).
  const streamingAnswer = mood.speaking
    ? scopedLocalMessages.find((m) => m.role === 'assistant' && m.isStreaming)
    : undefined;
  const speechText = streamingAnswer ? streamingAnswer.content : '';

  const isDashboardRoute =
    pathname === '/dashboard' || pathname.startsWith('/dashboard/') || pathname === '/monitor';
  const safeActiveDashboardId =
    isDashboardRoute && activeDashboardId && UUID_RE.test(activeDashboardId)
      ? activeDashboardId
      : null;

  const pageContext = {
    activeRoute: pathname,
    activeDashboardId: safeActiveDashboardId,
    selectedEntityId,
    selectedEntityLabel,
  };

  const handleSendMessage = async (text: string) => {
    const targetSessionKey = activeSessionKey;
    const prevPersistedRecord = queryClient.getQueryData<HermesSessionRecord | null>([
      'hermes-session',
      targetSessionKey,
    ]);
    const prevPersistedList =
      prevPersistedRecord?.messages ?? prevPersistedRecord?.messages_json ?? [];
    const prevPersistedCount = Array.isArray(prevPersistedList) ? prevPersistedList.length : 0;
    const prevLastPersistedId =
      prevPersistedCount > 0 ? prevPersistedList[prevPersistedCount - 1]?.id : undefined;

    const seq = ++optimisticSeqRef.current;
    const userMsg: ScopedCompanionMessage = {
      id: `usr-${Date.now()}-${seq}`,
      sessionKey: targetSessionKey,
      role: 'user',
      content: text,
      isOptimisticTurn: true,
    };
    const asstId = `asst-${Date.now()}-${seq}`;
    setLocalMessages((prev) => [
      ...prev.filter((m) => m.sessionKey === targetSessionKey),
      userMsg,
      {
        id: asstId,
        sessionKey: targetSessionKey,
        role: 'assistant',
        content: '...',
        isStreaming: true,
        isOptimisticTurn: true,
      },
    ]);
    setIsStreaming(true);
    setAssistantStreaming(true);
    moodActions.hermesStarted();

    try {
      let streamedText = '';
      let streamedThinking = '';
      await streamHermesChat(
        {
          sessionKey: targetSessionKey,
          message: text,
          origin: 'frieren_popover',
          pageContext: {
            active_route: pathname,
            active_dashboard_id: safeActiveDashboardId,
            selected_entity_id: selectedEntityId,
          },
        },
        {
          onThinking: (thinkingText) => {
            streamedThinking = thinkingText;
            setLocalMessages((prev) =>
              prev.map((m) =>
                m.id === asstId ? { ...m, thinkingText: streamedThinking } : m,
              ),
            );
          },
          onToken: (delta) => {
            streamedText += delta;
            moodActions.answerText();
            setLocalMessages((prev) =>
              prev.map((m) => (m.id === asstId ? { ...m, content: streamedText } : m)),
            );
          },
          onUndoAvailable: () => {
            queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
          },
          onApprovalRequired: () => {
            queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
          },
          onDone: (finalText) => {
            moodActions.hermesFinished();
            setLocalMessages((prev) =>
              prev.map((m) =>
                m.id === asstId
                  ? {
                      ...m,
                      content: finalText,
                      thinkingText: streamedThinking || m.thinkingText,
                      isStreaming: false,
                    }
                  : m,
              ),
            );
          },
        },
      );

      await queryClient.refetchQueries({ queryKey: ['hermes-session', targetSessionKey] });
      const refreshed = queryClient.getQueryData<HermesSessionRecord | null>([
        'hermes-session',
        targetSessionKey,
      ]);
      const persisted = refreshed?.messages ?? refreshed?.messages_json ?? [];
      const nextCount = Array.isArray(persisted) ? persisted.length : 0;
      const nextLastId = nextCount > 0 ? persisted[nextCount - 1]?.id : undefined;
      if (nextCount > prevPersistedCount || (nextCount > 0 && nextLastId !== prevLastPersistedId)) {
        setLocalMessages((prev) => prev.filter((m) => m.sessionKey !== targetSessionKey));
      }

      queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
      queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
    } catch {
      setLocalMessages((prev) =>
        prev.map((m) =>
          m.id === asstId
            ? {
                ...m,
                content: `[OFFLINE_MOCK] Tactical note recorded on ${pathname}.`,
                isStreaming: false,
              }
            : m,
        ),
      );
    } finally {
      setIsStreaming(false);
      setAssistantStreaming(false);
      moodActions.hermesFinished();
    }
  };

  return (
    <CompanionStage
      mode="popover"
      className="fixed bottom-4 right-4 z-50 w-[420px] max-w-[95vw]"
      online={dbOnline}
      gatewayMode={gatewayMode}
      scale={2}
      sessionKey={activeSessionKey}
      pageContext={pageContext}
      open={companionOpen}
      onOpenChange={setCompanionOpen}
      onExpandToHermes={(key) => {
        if (key) setActiveSessionKey(key);
        setCompanionOpen(false);
        onNavigate('/hermes');
      }}
      nudges={nudges}
      onDismissNudge={(id) => dismissNudgeMutation.mutate(id)}
      messages={combinedMessages}
      isStreaming={isStreaming}
      onSendMessage={handleSendMessage}
      undoActions={undoActions}
      onUndo={(undoId) => undoMutation.mutate(undoId)}
      pendingApprovals={pendingApprovals}
      onApprove={(id, payloadJson) => approveMutation.mutate({ id, payloadJson })}
      onReject={(id) => rejectMutation.mutate(id)}
      onDraftChange={moodActions.draft}
      renderPortrait={(pixelPortrait) => (
        <CompanionAvatarStage
          pixelPortrait={pixelPortrait}
          src={COMPANION_MESH_AVATAR_SRC}
          mood={mood}
          speechText={speechText}
          reducedMotion={reducedMotion}
          onInteraction={moodActions.interact}
        />
      )}
    />
  );
}
