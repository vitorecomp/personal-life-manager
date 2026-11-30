import { useCallback } from 'react';
import {
  apiErrorStatus,
  approveMcpAction,
  deleteGatewaySession,
  describeApiError,
  distillToVault,
  forkGatewaySession,
  rejectMcpAction,
  undoMcpAction,
  updateGatewaySession,
  type GatewaySessionView,
  type UpdateGatewaySessionBody,
} from '../api';
import { transcriptToMarkdown } from '../hermesModel';
import { gatewayMessagesKey, gatewaySessionKey } from './useGatewayChat';
import type { HermesData } from './useHermesData';

/**
 * User actions of the Hermes workspace: gateway session rename / pin / folder / archive / fork /
 * delete, sending a streamed turn (creating the session first for a fresh chat), MCP undo /
 * approve / reject, Distill to Vault and opening a citation. Legacy sessions are read-only.
 */
export function useHermesActions(data: HermesData) {
  const {
    queryClient,
    select,
    selection,
    activeGatewayId,
    activeLegacyKey,
    activeTitle,
    gatewaySessions,
    setRailError,
    draft,
    setDraft,
    isBusy,
    send,
    createSession,
    turn,
    inspectorMessages,
    setOrbOn,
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
  } = data;

  const refreshSession = async (sessionId: string) => {
    await queryClient.invalidateQueries({ queryKey: ['hermes-gateway-sessions'] });
    await queryClient.invalidateQueries({ queryKey: gatewaySessionKey(sessionId) });
  };

  const patchSession = async (sessionId: string, patch: UpdateGatewaySessionBody, what: string) => {
    setRailError(null);
    try {
      const updated = await updateGatewaySession(sessionId, patch);
      queryClient.setQueryData(gatewaySessionKey(sessionId), updated);
      await refreshSession(sessionId);
    } catch (err) {
      setRailError(describeApiError(err, `Could not ${what} the session`));
    }
  };

  const handleToggleOrb = () => setOrbOn((v) => !v);

  const handleRenameSession = (sessionId: string, title: string) =>
    patchSession(sessionId, { title }, 'rename');

  const handleTogglePinSession = (session: GatewaySessionView) =>
    patchSession(session.id, { pinned: !session.pinned }, 'pin');

  const handleToggleArchiveSession = (session: GatewaySessionView) =>
    patchSession(session.id, { archived: !session.archived }, 'archive');

  /** `""` clears the folder. */
  const handleSetFolder = (sessionId: string, folder: string) =>
    patchSession(sessionId, { folder: folder.trim() }, 'move');

  /** Branches the whole transcript (the gateway ends the source session as `branched`). */
  const handleForkSession = async (sessionId: string) => {
    setRailError(null);
    try {
      const fork = await forkGatewaySession(sessionId);
      queryClient.setQueryData(gatewaySessionKey(fork.id), fork);
      await queryClient.invalidateQueries({ queryKey: ['hermes-gateway-sessions'] });
      await queryClient.invalidateQueries({ queryKey: gatewaySessionKey(sessionId) });
      select({ kind: 'gateway', id: fork.id });
    } catch (err) {
      setRailError(describeApiError(err, 'Could not fork the session'));
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    setRailError(null);
    try {
      await deleteGatewaySession(sessionId);
      queryClient.removeQueries({ queryKey: gatewaySessionKey(sessionId), exact: true });
      queryClient.removeQueries({ queryKey: gatewayMessagesKey(sessionId), exact: true });
      await queryClient.invalidateQueries({ queryKey: ['hermes-gateway-sessions'] });
      if (sessionId === activeGatewayId) {
        const next = gatewaySessions.find((s) => s.id !== sessionId);
        select(next ? { kind: 'gateway', id: next.id } : null);
      }
    } catch (err) {
      setRailError(describeApiError(err, 'Could not delete the session'));
    }
  };

  /** Streams one turn into the active gateway session (a fresh chat gets one created first). */
  const handleSend = async (rawMessage?: string) => {
    const text = (rawMessage ?? draft).trim();
    if (!text || isBusy || selection?.kind === 'legacy') return;
    let sessionId = activeGatewayId;
    if (!sessionId) {
      const created = await createSession();
      if (!created) return;
      sessionId = created.id;
    }
    setDraft('');
    await send({ sessionId, text });
  };

  // Undo with graceful 409 Conflict handling (F25-R10, F25-K03)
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
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      await queryClient.invalidateQueries({ queryKey: ['routines'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboards'] });
    } catch (err) {
      if (apiErrorStatus(err) === 409) {
        // Already undone or window closed: mark reverted cleanly without unhandled error
        setLocalUndoneIds((prev) => ({ ...prev, [undoId]: true }));
        setUndoNotes((prev) => ({ ...prev, [undoId]: describeApiError(err, 'Already undone') }));
      } else {
        setUndoErrors((prev) => ({ ...prev, [undoId]: describeApiError(err, 'Failed to undo action') }));
      }
    } finally {
      setBusyUndoId(null);
    }
  };

  // Approve / Reject (F25-R11)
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
    } catch (err) {
      setApprovalErrors((prev) => ({
        ...prev,
        [approvalId]: describeApiError(err, 'Failed to cancel approval'),
      }));
    } finally {
      setBusyApprovalId(null);
    }
  };

  // Distill to Vault Inbox (04:37, F25-R17): the transcript as Markdown, gateway or legacy alike.
  const handleDistillToVault = async (customTitle?: string) => {
    setDistillPending(true);
    setDistillError(null);
    try {
      const sessionRef = activeGatewayId ?? activeLegacyKey ?? 'hermes-draft';
      const title = customTitle?.trim() || activeTitle || `Hermes Session ${sessionRef}`;
      const exportMessages =
        inspectorMessages.length > 0
          ? inspectorMessages
          : turn?.text
            ? [
                { role: 'user' as const, rawRole: 'user', content: turn.userText },
                { role: 'assistant' as const, rawRole: 'assistant', content: turn.text },
              ]
            : [{ role: 'assistant' as const, rawRole: 'assistant', content: draft || title }];
      const result = await distillToVault({
        title,
        content_md: transcriptToMarkdown(title, sessionRef, exportMessages),
        session_key: sessionRef,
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

  const handleSelectCitation = useCallback(
    (notePath: string) => {
      setInspectorOpen(true);
      setSelectedNotePath(notePath);
    },
    [setInspectorOpen, setSelectedNotePath],
  );

  return {
    handleToggleOrb,
    handleRenameSession,
    handleTogglePinSession,
    handleToggleArchiveSession,
    handleSetFolder,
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
