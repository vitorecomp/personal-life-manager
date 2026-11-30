import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiErrorStatus, describeApiError } from '../api';
import { newGatewayTurn, reduceGatewayEvent, type GatewayLiveTurn } from '../gatewayModel';
import { streamGatewayChat } from '../gatewayStream';
import { useAppStore } from '../../../shared/store/appStore';

export const gatewayMessagesKey = (sessionId: string) => ['hermes-gateway-messages', sessionId] as const;
export const gatewaySessionKey = (sessionId: string) => ['hermes-gateway-session', sessionId] as const;

function persistedCount(data: unknown): number {
  return Array.isArray(data) ? data.length : 0;
}

export interface UseGatewayChatResult {
  /** Turn shown for the session (in flight, failed, aborted, or done but not yet in the transcript). */
  turn: GatewayLiveTurn | null;
  /** Last completed turn of the session, kept after the transcript absorbed it (Thinking Orb). */
  lastCompleted: GatewayLiveTurn | null;
  /** A turn is streaming (in any session). */
  isBusy: boolean;
  busySessionId: string | null;
  send: (args: { sessionId: string; text: string }) => Promise<void>;
  /** Closes the stream; the gateway interrupts a run whose client disconnects. */
  stop: () => void;
}

/**
 * Chat turns over the gateway's session chat SSE: every event is folded into the live turn as it
 * arrives (real streaming). When the stream ends the transcript is refetched; a turn whose rows
 * landed in it is replaced by them, one that did not (error, nothing stored) stays visible.
 */
export function useGatewayChat(sessionId: string | null): UseGatewayChatResult {
  const queryClient = useQueryClient();
  const setAssistantStreaming = useAppStore((s) => s.setAssistantStreaming);

  const [turns, setTurns] = useState<Record<string, GatewayLiveTurn>>({});
  const [completed, setCompleted] = useState<Record<string, GatewayLiveTurn>>({});
  const [busySessionId, setBusySessionId] = useState<string | null>(null);

  // Source of truth for the turns (read synchronously after the stream); state mirrors it.
  const turnsRef = useRef(turns);
  const commitTurns = useCallback((next: Record<string, GatewayLiveTurn>) => {
    turnsRef.current = next;
    setTurns(next);
  }, []);

  const aliveRef = useRef(true);
  const controllerRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const seqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      // Leaving /hermes must not leak a stream or leave the shell in "thinking".
      if (controllerRef.current) {
        controllerRef.current.abort();
        controllerRef.current = null;
        busyRef.current = false;
        setAssistantStreaming(false);
      }
    };
  }, [setAssistantStreaming]);

  const patchTurn = useCallback(
    (key: string, localId: string, fn: (t: GatewayLiveTurn) => GatewayLiveTurn) => {
      if (!aliveRef.current) return;
      const current = turnsRef.current[key];
      if (!current || current.localId !== localId) return;
      commitTurns({ ...turnsRef.current, [key]: fn(current) });
    },
    [commitTurns],
  );

  const send = useCallback(
    async ({ sessionId: key, text }: { sessionId: string; text: string }) => {
      if (!text.trim() || busyRef.current) return;

      const localId = `gw-turn-${Date.now().toString(36)}-${++seqRef.current}`;
      const turn = newGatewayTurn({
        localId,
        sessionId: key,
        userText: text,
        baselineCount: persistedCount(queryClient.getQueryData(gatewayMessagesKey(key))),
        nowMs: Date.now(),
      });
      const controller = new AbortController();
      controllerRef.current = controller;
      busyRef.current = true;
      setBusySessionId(key);
      setAssistantStreaming(true);
      commitTurns({ ...turnsRef.current, [key]: turn });

      let sawTools = false;
      let failed: unknown = null;
      try {
        await streamGatewayChat({ sessionId: key, message: text, signal: controller.signal }, (ev) => {
          if (ev.event.startsWith('tool.') || ev.event === 'approval.request') sawTools = true;
          patchTurn(key, localId, (t) => reduceGatewayEvent(t, ev));
        });
      } catch (err) {
        failed = err;
      }

      const aborted =
        controller.signal.aborted || (failed instanceof Error && failed.name === 'AbortError');
      if (controllerRef.current === controller) controllerRef.current = null;
      busyRef.current = false;
      if (!aliveRef.current) return;

      const finishedAtMs = Date.now();
      patchTurn(key, localId, (t) => {
        if (aborted) return { ...t, phase: 'aborted', finishedAtMs };
        if (failed) {
          return {
            ...t,
            phase: 'error',
            finishedAtMs,
            error: `${describeApiError(failed, 'Hermes did not answer')}${
              apiErrorStatus(failed) === 409 ? ' — this session belongs to another surface' : ''
            }`,
          };
        }
        return { ...t, phase: t.error ? 'error' : 'done', finishedAtMs };
      });
      setBusySessionId(null);
      setAssistantStreaming(false);

      try {
        await Promise.all([
          queryClient.refetchQueries({ queryKey: gatewayMessagesKey(key), exact: true }),
          queryClient.refetchQueries({ queryKey: gatewaySessionKey(key), exact: true }),
        ]);
      } catch {
        // The live turn stays visible; the transcript query reports its own failure.
      }
      if (!aliveRef.current) return;

      const persisted = persistedCount(queryClient.getQueryData(gatewayMessagesKey(key)));
      const current = turnsRef.current[key];
      if (
        current &&
        current.localId === localId &&
        current.phase !== 'error' &&
        persisted > current.baselineCount
      ) {
        if (current.phase === 'done') setCompleted((c) => ({ ...c, [key]: current }));
        const next = { ...turnsRef.current };
        delete next[key];
        commitTurns(next);
      }

      queryClient.invalidateQueries({ queryKey: ['hermes-gateway-sessions'] });
      if (sawTools) {
        queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
        queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      }
    },
    [commitTurns, patchTurn, queryClient, setAssistantStreaming],
  );

  const stop = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  return {
    turn: sessionId ? turns[sessionId] ?? null : null,
    lastCompleted: sessionId ? completed[sessionId] ?? null : null,
    isBusy: busySessionId !== null,
    busySessionId,
    send,
    stop,
  };
}
