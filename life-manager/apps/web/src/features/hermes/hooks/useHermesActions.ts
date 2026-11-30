import { useCallback } from 'react';
import {
  apiErrorStatus,
  approveMcpAction,
  deleteHermesSession,
  describeApiError,
  distillToVault,
  forkHermesSession,
  rejectMcpAction,
  undoMcpAction,
  updateHermesSession,
  type HermesSessionDto,
} from '../api';
import { newHermesSessionKey, parseComposerDraft, transcriptToMarkdown } from '../hermesModel';
import type { HermesData } from './useHermesData';

/**
 * User actions of the Hermes workspace: sticky high-level mode, session CRUD / fork, sending a
 * chat turn, MCP undo / approve / reject, Distill to Vault and opening a citation.
 */
export function useHermesActions(data: HermesData) {
  const {
    queryClient,
    activeSessionKey,
    selectedProfileSlug,
    draft,
    setDraft,
    setHighLevelOverrides,
    setInspectorOpen,
    setSelectedNotePath,
    setDistillPending,
    setDistillError,
    setLastDistilled,
    setBusyUndoId,
    setLocalUndoneIds,
    setUndoErrors,
    setUndoNotes,
    setBusyApprovalId,
    setLocalApprovalStatus,
    setApprovalErrors,
    selectSession,
    sessions,
    turn,
    isBusy,
    send,
    activeSessionSummary,
    messages,
    highLevelMode,
  } = data;

  // Toggle sticky high_level_mode (PATCH /api/hermes/sessions/{key})
  const handleToggleHighLevelMode = async () => {
    const next = !highLevelMode;
    setHighLevelOverrides((prev) => ({ ...prev, [activeSessionKey]: next }));
    if (activeSessionSummary) {
      try {
        await updateHermesSession(activeSessionKey, { high_level_mode: next });
        queryClient.invalidateQueries({ queryKey: ['hermes-session', activeSessionKey] });
        queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      } catch {
        // Keep local toggle state if session row doesn't exist yet
      }
    }
  };

  // Session CRUD actions
  const handleRenameSession = async (sessionKey: string, nextTitle: string) => {
    try {
      await updateHermesSession(sessionKey, { title: nextTitle });
      await queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', sessionKey] });
    } catch {
      // Ignore error
    }
  };

  const handleTogglePinSession = async (session: HermesSessionDto) => {
    try {
      await updateHermesSession(session.session_key, { pinned: !session.pinned });
      await queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', session.session_key] });
    } catch {
      // Ignore error
    }
  };

  const handleToggleArchiveSession = async (session: HermesSessionDto) => {
    try {
      await updateHermesSession(session.session_key, { archived: !session.archived });
      await queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', session.session_key] });
    } catch {
      // Ignore error
    }
  };

  const handleForkSession = async (sessionKey: string, turnIndex?: number) => {
    try {
      const forked = await forkHermesSession(sessionKey, {
        turn_index: turnIndex,
      });
      await queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      if (forked?.session_key) {
        selectSession(forked.session_key);
      }
    } catch {
      // Ignore error
    }
  };

  const handleDeleteSession = async (sessionKey: string) => {
    try {
      await deleteHermesSession(sessionKey);
      await queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
      if (sessionKey === activeSessionKey) {
        const remaining = sessions.filter((s) => s.session_key !== sessionKey);
        const fallbackKey = remaining[0]?.session_key ?? newHermesSessionKey();
        selectSession(fallbackKey);
      }
    } catch {
      // Ignore error
    }
  };

  // Send chat turn
  const handleSend = async (rawMessage?: string) => {
    const text = (rawMessage ?? draft).trim();
    if (!text || isBusy) return;
    const parsed = parseComposerDraft(text);
    const effectiveOrb = highLevelMode || parsed.commandActivatesOrb;
    if (parsed.commandActivatesOrb && !highLevelMode) {
      setHighLevelOverrides((prev) => ({ ...prev, [activeSessionKey]: true }));
    }
    setDraft('');
    await send({
      sessionKey: activeSessionKey,
      text,
      highLevelMode: effectiveOrb,
      mentions: parsed.mentions,
      slashCommand: parsed.slashSpec?.sendAsSlashCommand ? parsed.slashCommand : null,
      profileSlug: selectedProfileSlug === 'default' ? null : selectedProfileSlug,
    });
  };

  // Undo handler with graceful 409 Conflict handling (F25-R10, F25-K03)
  const handleUndo = async (undoId: string) => {
    setBusyUndoId(undoId);
    setUndoErrors((prev) => {
      const next = { ...prev };
      delete next[undoId];
      return next;
    });
    try {
      await undoMcpAction(undoId);
      setLocalUndoneIds((prev) => ({ ...prev, [undoId]: true }));
      setUndoNotes((prev) => ({ ...prev, [undoId]: 'Action reverted' }));
      await queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', activeSessionKey] });
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      await queryClient.invalidateQueries({ queryKey: ['routines'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    } catch (err) {
      const status = apiErrorStatus(err);
      if (status === 409) {
        // Already undone or window closed: mark reverted cleanly without unhandled error
        setLocalUndoneIds((prev) => ({ ...prev, [undoId]: true }));
        setUndoNotes((prev) => ({
          ...prev,
          [undoId]: describeApiError(err, 'Already undone'),
        }));
      } else {
        setUndoErrors((prev) => ({
          ...prev,
          [undoId]: describeApiError(err, 'Failed to undo action'),
        }));
      }
    } finally {
      setBusyUndoId(null);
    }
  };

  // Approve / Reject handlers (F25-R11)
  const handleApprove = async (approvalId: string, payloadOverride?: unknown) => {
    setBusyApprovalId(approvalId);
    setApprovalErrors((prev) => {
      const next = { ...prev };
      delete next[approvalId];
      return next;
    });
    try {
      await approveMcpAction(approvalId, payloadOverride);
      setLocalApprovalStatus((prev) => ({ ...prev, [approvalId]: 'approved' }));
      await queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
      await queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', activeSessionKey] });
    } catch (err) {
      setApprovalErrors((prev) => ({
        ...prev,
        [approvalId]: describeApiError(err, 'Approval execution failed'),
      }));
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleReject = async (approvalId: string) => {
    setBusyApprovalId(approvalId);
    setApprovalErrors((prev) => {
      const next = { ...prev };
      delete next[approvalId];
      return next;
    });
    try {
      await rejectMcpAction(approvalId);
      setLocalApprovalStatus((prev) => ({ ...prev, [approvalId]: 'rejected' }));
      await queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
      await queryClient.invalidateQueries({ queryKey: ['hermes-session', activeSessionKey] });
    } catch (err) {
      setApprovalErrors((prev) => ({
        ...prev,
        [approvalId]: describeApiError(err, 'Failed to cancel approval'),
      }));
    } finally {
      setBusyApprovalId(null);
    }
  };

  // Distill to Vault Inbox handler (04:37, F25-R17)
  const handleDistillToVault = async (customTitle?: string) => {
    setDistillPending(true);
    setDistillError(null);
    try {
      const title =
        customTitle?.trim() ||
        activeSessionSummary?.title ||
        `Hermes Session ${activeSessionKey}`;
      const exportMessages =
        messages.length > 0
          ? messages
          : turn?.text
            ? [
                { role: 'user' as const, rawRole: 'user', content: turn.userText },
                { role: 'assistant' as const, rawRole: 'assistant', content: turn.text },
              ]
            : [{ role: 'assistant' as const, rawRole: 'assistant', content: draft || title }];
      const contentMd = transcriptToMarkdown(title, activeSessionKey, exportMessages);
      const result = await distillToVault({
        title,
        content_md: contentMd,
        session_key: activeSessionKey,
        tags: ['hermes', 'distilled'],
      });
      setLastDistilled(result);
      await queryClient.invalidateQueries({ queryKey: ['vault-notes'] });
    } catch (err) {
      setDistillError(describeApiError(err, 'Failed to distill insight to Vault Inbox'));
    } finally {
      setDistillPending(false);
    }
  };

  // Open citation in Inspector Drawer
  const handleSelectCitation = useCallback((notePath: string) => {
    setInspectorOpen(true);
    setSelectedNotePath(notePath);
  }, []);

  return {
    handleToggleHighLevelMode,
    handleRenameSession,
    handleTogglePinSession,
    handleToggleArchiveSession,
    handleForkSession,
    handleDeleteSession,
    handleSend,
    handleUndo,
    handleApprove,
    handleReject,
    handleDistillToVault,
    handleSelectCitation,
  };
}

export type HermesActions = ReturnType<typeof useHermesActions>;
