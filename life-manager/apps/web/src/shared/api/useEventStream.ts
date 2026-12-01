import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';

/**
 * Query key of the latest `knight_run_activity` per knight (`{ [agent_id]: activity }`), written by the
 * stream below and read by the guild hall's bubbles. Never fetched: it only holds what the stream says.
 */
export const KNIGHT_ACTIVITY_QUERY_KEY = ['knight-activity'] as const;

export interface KnightActivityEvent {
  run_id: string;
  agent_id: string;
  kind: string;
  tool?: string | null;
  verb?: string | null;
  preview?: string | null;
  timestamp?: string;
  /** `Date.now()` when the event arrived. */
  receivedAt: number;
}

export type KnightActivityMap = Record<string, KnightActivityEvent>;

export function recordKnightActivity(queryClient: QueryClient, data: Record<string, unknown>): void {
  const agentId = data.agent_id ?? data.agentId;
  if (agentId === undefined || agentId === null) return;
  const event: KnightActivityEvent = {
    run_id: String(data.run_id ?? data.runId ?? ''),
    agent_id: String(agentId),
    kind: String(data.kind ?? 'message'),
    tool: typeof data.tool === 'string' ? data.tool : null,
    verb: typeof data.verb === 'string' ? data.verb : null,
    preview: typeof data.preview === 'string' ? data.preview : null,
    timestamp: typeof data.timestamp === 'string' ? data.timestamp : undefined,
    receivedAt: Date.now(),
  };
  queryClient.setQueryData<KnightActivityMap>(KNIGHT_ACTIVITY_QUERY_KEY, (prev) => ({
    ...(prev ?? {}),
    [event.agent_id]: event,
  }));
}

/**
 * Character gallery (Config › GALLERY): the generation job list, the character assets (every list and
 * detail lives under `['gallery', …]`) and the credits. `gallery_job_updated` patches the job in place
 * (progress bars move without a refetch) and refreshes the assets and credits when a job ends.
 */
export const GALLERY_QUERY_KEY = ['gallery'] as const;
export const GALLERY_JOBS_QUERY_KEY = ['gallery-jobs'] as const;
export const GALLERY_CREDITS_QUERY_KEY = ['gallery-credits'] as const;

const GALLERY_JOB_TERMINAL = new Set(['done', 'failed', 'cancelled']);

export function recordGalleryJobUpdate(queryClient: QueryClient, data: Record<string, unknown>): void {
  const rawId = data.job_id ?? data.jobId ?? data.id;
  const jobId = rawId === undefined || rawId === null ? null : String(rawId);
  const status = typeof data.status === 'string' ? data.status.toLowerCase() : null;
  let patched = false;
  if (jobId) {
    queryClient.setQueryData<unknown>(GALLERY_JOBS_QUERY_KEY, (prev: unknown) => {
      if (!Array.isArray(prev)) return prev;
      return prev.map((job) => {
        if (!job || typeof job !== 'object' || String((job as { id?: unknown }).id) !== jobId) return job;
        patched = true;
        const current = job as Record<string, unknown>;
        return {
          ...current,
          ...(status ? { status } : {}),
          ...(data.progress && typeof data.progress === 'object' ? { progress: data.progress } : {}),
          ...(data.asset_id !== undefined && data.asset_id !== null ? { asset_id: String(data.asset_id) } : {}),
          ...(typeof data.error === 'string' ? { error: data.error } : {}),
          updated_at: typeof data.timestamp === 'string' ? data.timestamp : new Date().toISOString(),
        };
      });
    });
  }
  // A job we don't know yet (queued from another tab, a regenerated pose): fetch the list.
  if (!patched) void queryClient.invalidateQueries({ queryKey: GALLERY_JOBS_QUERY_KEY });
  if (!status || GALLERY_JOB_TERMINAL.has(status)) {
    void queryClient.invalidateQueries({ queryKey: GALLERY_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
  }
}

/** Receives every stream event after the stream has refreshed the matching queries. */
export type EventStreamListener = (type: string, data: Record<string, unknown> | null) => void;

const eventStreamListeners = new Set<EventStreamListener>();

/**
 * Lets a feature react to the stream's events themselves (the Frieren popup smiles when a task is
 * done), not only to the queries they refresh. Returns the unsubscribe function.
 */
export function subscribeToEventStream(listener: EventStreamListener): () => void {
  eventStreamListeners.add(listener);
  return () => {
    eventStreamListeners.delete(listener);
  };
}

function notifyEventStreamListeners(type: string, data: Record<string, unknown> | null): void {
  for (const listener of eventStreamListeners) {
    try {
      listener(type, data);
    } catch {
      // A listener's failure must not break the stream.
    }
  }
}

export function useEventStream(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.EventSource === 'undefined') {
      return undefined;
    }

    let source: EventSource | null = null;
    try {
      source = new window.EventSource('/api/events/stream');
    } catch {
      return undefined;
    }

    const handleInvalidateAll = (eventType: string) => {
      if (eventType.includes('dashboard') || eventType.includes('widget')) {
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['life-score'] });
      }
      if (eventType.includes('server')) {
        queryClient.invalidateQueries({ queryKey: ['servers'] });
        queryClient.invalidateQueries({ queryKey: ['servers-summary'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
      }
      if (eventType.includes('timer')) {
        queryClient.invalidateQueries({ queryKey: ['active-timer'] });
        queryClient.invalidateQueries({ queryKey: ['time-stats'] });
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['tasks-capacity'] });
        queryClient.invalidateQueries({ queryKey: ['tasks-flow'] });
        queryClient.invalidateQueries({ queryKey: ['time-sessions'] });
        queryClient.invalidateQueries({ queryKey: ['ideal-week'] });
        queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
      }
      if (eventType.includes('task')) {
        queryClient.invalidateQueries({ queryKey: ['tasks'] });
        queryClient.invalidateQueries({ queryKey: ['projects'] });
        queryClient.invalidateQueries({ queryKey: ['tasks-flow'] });
        queryClient.invalidateQueries({ queryKey: ['tasks-capacity'] });
        queryClient.invalidateQueries({ queryKey: ['time-sessions'] });
        queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
        queryClient.invalidateQueries({ queryKey: ['goals'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['life-score'] });
      }
      if (eventType.includes('routine')) {
        queryClient.invalidateQueries({ queryKey: ['routines'] });
        queryClient.invalidateQueries({ queryKey: ['routines-analytics'] });
        queryClient.invalidateQueries({ queryKey: ['ideal-week'] });
        queryClient.invalidateQueries({ queryKey: ['daily-checkin'] });
        queryClient.invalidateQueries({ queryKey: ['weekly-review'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['life-score'] });
      }
      if (eventType.includes('mcp') || eventType.includes('approval') || eventType.includes('undo')) {
        queryClient.invalidateQueries({ queryKey: ['mcp-approvals'] });
        queryClient.invalidateQueries({ queryKey: ['mcp-undo'] });
        queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
        queryClient.invalidateQueries({ queryKey: ['hermes-session'] });
        queryClient.invalidateQueries({ queryKey: ['guild-state'] });
      }
      if (eventType.includes('knight') || eventType.includes('agent')) {
        queryClient.invalidateQueries({ queryKey: ['agents'] });
        queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
        queryClient.invalidateQueries({ queryKey: ['agent-runs'] });
        queryClient.invalidateQueries({ queryKey: ['agent-run-detail'] });
        queryClient.invalidateQueries({ queryKey: ['hermes-sessions'] });
        queryClient.invalidateQueries({ queryKey: ['hermes-sessions-sync'] });
        queryClient.invalidateQueries({ queryKey: ['guild-state'] });
        queryClient.invalidateQueries({ queryKey: ['guild-runs'] });
      }
      if (
        eventType.includes('youtube') ||
        eventType.includes('vault') ||
        eventType.includes('course') ||
        eventType.includes('review')
      ) {
        queryClient.invalidateQueries({ queryKey: ['vault-notes'] });
        queryClient.invalidateQueries({ queryKey: ['courses'] });
        queryClient.invalidateQueries({ queryKey: ['courses-youtube'] });
        queryClient.invalidateQueries({ queryKey: ['courses-spaced-reviews'] });
        queryClient.invalidateQueries({ queryKey: ['course-detail'] });
        queryClient.invalidateQueries({ queryKey: ['goals'] });
        queryClient.invalidateQueries({ queryKey: ['goals-blueprint'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['life-score'] });
      }
      if (
        eventType.includes('portfolio') ||
        eventType.includes('finance') ||
        eventType.includes('quote') ||
        eventType.includes('asset')
      ) {
        queryClient.invalidateQueries({ queryKey: ['finance-assets'] });
        queryClient.invalidateQueries({ queryKey: ['finance-allocation'] });
        queryClient.invalidateQueries({ queryKey: ['finance-retirement'] });
        queryClient.invalidateQueries({ queryKey: ['finance-monthly-plans'] });
        queryClient.invalidateQueries({ queryKey: ['finance-candles'] });
        queryClient.invalidateQueries({ queryKey: ['finance-snapshots'] });
        // Market data, ledger and portfolio views (`features/finance/financeQueries.ts`).
        queryClient.invalidateQueries({ queryKey: ['finance-market-candles'] });
        queryClient.invalidateQueries({ queryKey: ['finance-positions'] });
        queryClient.invalidateQueries({ queryKey: ['finance-portfolio-history'] });
        queryClient.invalidateQueries({ queryKey: ['finance-allocation-history'] });
        queryClient.invalidateQueries({ queryKey: ['finance-transactions'] });
        queryClient.invalidateQueries({ queryKey: ['finance-imports'] });
        queryClient.invalidateQueries({ queryKey: ['goals'] });
        queryClient.invalidateQueries({ queryKey: ['goals-blueprint'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['life-score'] });
        queryClient.invalidateQueries({ queryKey: ['companion-nudges'] });
      }
      if (eventType.includes('goal') || eventType.includes('okr') || eventType.includes('cycle')) {
        queryClient.invalidateQueries({ queryKey: ['goals'] });
        queryClient.invalidateQueries({ queryKey: ['goals-blueprint'] });
        queryClient.invalidateQueries({ queryKey: ['goals-cycles'] });
        queryClient.invalidateQueries({ queryKey: ['dashboards'] });
        queryClient.invalidateQueries({ queryKey: ['life-score'] });
        queryClient.invalidateQueries({ queryKey: ['companion-nudges'] });
      }
      if (eventType.includes('companion') || eventType.includes('nudge')) {
        queryClient.invalidateQueries({ queryKey: ['companion-nudges'] });
      }
    };

    const eventNames = [
      'dashboard_updated',
      'widget_refreshed',
      'server_status_changed',
      'timer_updated',
      'task_mutated',
      'routine_logged',
      'youtube_crawler_synced',
      'portfolio_price_alert',
      // Market data refreshed, ledger changed or a file imported (`reason`: market_refresh | ledger | import).
      'portfolio_updated',
      'goal_pace_at_risk',
      'knight_run_updated',
      'knight_run_activity',
      'gallery_job_updated',
      'mcp_approval_required',
      'mcp_undo_available',
      'companion_nudge',
      'system_event',
      'message',
    ];

    const listeners: Array<{ name: string; fn: (e: MessageEvent) => void }> = [];

    // The backend opens every stream with a `connected` event. After the first one, another
    // `connected` (or one that follows a dropped/failed connection) means the EventSource
    // reconnected, e.g. across a backend restart, and events published meanwhile were lost:
    // refresh every query instead of trying to work out which ones went stale.
    let connectedBefore = false;
    let droppedSinceConnect = false;
    const handleConnected = () => {
      if (connectedBefore || droppedSinceConnect) {
        queryClient.invalidateQueries();
      }
      connectedBefore = true;
      droppedSinceConnect = false;
    };
    const handleError = () => {
      droppedSinceConnect = true;
    };
    source.addEventListener('connected', handleConnected as EventListener);
    listeners.push({ name: 'connected', fn: handleConnected });
    source.addEventListener('error', handleError as EventListener);
    listeners.push({ name: 'error', fn: handleError });

    for (const name of eventNames) {
      const fn = (e: MessageEvent) => {
        let parsedType = name;
        let parsedData: Record<string, unknown> | null = null;
        if (e.data) {
          try {
            const data = JSON.parse(e.data);
            if (data && typeof data === 'object') {
              parsedData = data as Record<string, unknown>;
              if (data.type) parsedType = String(data.type).toLowerCase();
            }
          } catch {
            // Ignore non-JSON frame
          }
        }
        // A character generation job moved: patch its progress, refresh the gallery when it ends.
        if (parsedType === 'gallery_job_updated') {
          recordGalleryJobUpdate(queryClient, parsedData ?? {});
          notifyEventStreamListeners(parsedType, parsedData);
          return;
        }
        // Tool calls and messages of a running knight: only the guild bubbles change, nothing to refetch.
        if (parsedType === 'knight_run_activity') {
          if (parsedData) recordKnightActivity(queryClient, parsedData);
          notifyEventStreamListeners(parsedType, parsedData);
          return;
        }
        if (parsedType === 'knight_run_updated' && parsedData) {
          const rawAgentId = parsedData.agent_id ?? parsedData.agentId;
          const rawAgentSlug = parsedData.agent_slug ?? parsedData.agentSlug;
          const rawRunId = parsedData.run_id ?? parsedData.runId;
          const normAgentId =
            rawAgentId !== undefined && rawAgentId !== null ? String(rawAgentId) : undefined;
          const normAgentSlug =
            rawAgentSlug !== undefined && rawAgentSlug !== null ? String(rawAgentSlug) : undefined;
          const normRunId =
            rawRunId !== undefined && rawRunId !== null ? String(rawRunId) : undefined;
          queryClient.setQueryData(['knight-live-cast'], {
            ...parsedData,
            agent_id: normAgentId,
            agentId: normAgentId,
            agent_slug: normAgentSlug,
            agentSlug: normAgentSlug,
            run_id: normRunId,
            runId: normRunId,
            status: parsedData.status ? String(parsedData.status) : 'running',
            receivedAt: Date.now(),
          });
        }
        handleInvalidateAll(parsedType);
        notifyEventStreamListeners(parsedType, parsedData);
      };
      source.addEventListener(name, fn as EventListener);
      listeners.push({ name, fn });
    }

    return () => {
      if (source) {
        for (const l of listeners) {
          source.removeEventListener(l.name, l.fn as EventListener);
        }
        source.close();
      }
    };
  }, [queryClient]);
}
