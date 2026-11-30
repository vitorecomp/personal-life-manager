import { Network } from '@capacitor/network';
import {
  type CompanionAnimationHint,
  type CompanionApprovalRequest,
  type CompanionChatMessage,
  type CompanionNudge,
  CompanionStage,
  type CompanionUndoAction,
  FUI_TOKENS,
  FuiBadge,
  FuiButton,
  MicroAnimIcon,
  SystemApertureLogo,
} from '@hermes/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type DayProfile,
  type MobileDailyCheckinRow,
  type MobileOfflinePhraseRow,
  type MobileProjectRow,
  type MobileRoutineStackView,
  MobileSqliteEngine,
  type MobileTaskRow,
  type MobileTimeSessionRow,
  type MobileUplinkConfigRow,
  type TimerMode,
} from './db/sqliteEngine';
import { generateUuidV7 } from './db/uuidv7';
import {
  type DeltaSyncResult,
  dismissCompanionNudge,
  executeMcpApproval,
  executeMcpUndo,
  fetchCompanionNudges,
  probeAndVerifyUplink,
  runDeltaSync,
  streamCompanionChat,
  type UplinkProbeResult,
} from './services/uplinkSync';
import { CompanionSurface } from './views/CompanionSurface';
import { RoutinesSurface } from './views/RoutinesSurface';
import { TodosSurface } from './views/TodosSurface';
import { UplinkConfigSurface } from './views/UplinkConfigSurface';

export const ALLOWED_MOBILE_SURFACES = [
  'ROUTINES',
  'TODOS',
  'COMPANION',
  'UPLINK_CONFIG',
] as const;

export type MobileSurface = (typeof ALLOWED_MOBILE_SURFACES)[number];

const EXCLUDED_DESKTOP_ROUTES = new Set([
  '/dashboard',
  '/monitor',
  '/hermes',
  '/agents',
  '/goals',
  '/courses',
  '/finance',
]);

function resolvePathnameRoute(pathname: string): {
  initialSurface: MobileSurface;
  excludedRoute: string | null;
} {
  const clean = (pathname || '/').trim().toLowerCase().replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '/index.html' || clean === '/routines') {
    return { initialSurface: 'ROUTINES', excludedRoute: null };
  }
  if (clean === '/todos') {
    return { initialSurface: 'TODOS', excludedRoute: null };
  }
  if (clean === '/companion') {
    return { initialSurface: 'COMPANION', excludedRoute: null };
  }
  if (clean === '/uplink' || clean === '/uplink_config' || clean === '/settings') {
    return { initialSurface: 'UPLINK_CONFIG', excludedRoute: null };
  }
  if (EXCLUDED_DESKTOP_ROUTES.has(clean)) {
    return { initialSurface: 'ROUTINES', excludedRoute: pathname };
  }
  return { initialSurface: 'ROUTINES', excludedRoute: pathname };
}

const DEFAULT_UPLINK_FALLBACK: MobileUplinkConfigRow = {
  id: 1,
  client_id: '01932a00-0000-7000-8000-000000000001',
  primary_server_url: 'http://127.0.0.1:8080',
  fallback_server_url: '',
  active_server_url: 'http://127.0.0.1:8080',
  encrypted_pat: '',
  token_prefix: '',
  last_server_seq: 0,
  last_sync_at: null,
  last_verified_at: null,
  last_latency_ms: null,
  uplink_status: 'offline',
  session_key: 'mobile-companion-main',
  updated_at: '2026-11-14T08:00:00.000Z',
};

/** What one uplink sync pass does: probe first (verify + pick the active URL), then delta sync. */
interface SyncPlan {
  probe: boolean;
  fetchNudges: boolean;
}

const TAB_DATA_MAP: Record<MobileSurface, string> = {
  ROUTINES: 'routines',
  TODOS: 'todos',
  COMPANION: 'companion',
  UPLINK_CONFIG: 'uplink',
};

export function App() {
  const routeInit = resolvePathnameRoute(
    typeof window !== 'undefined' ? window.location.pathname : '/',
  );

  const [activeSurface, setActiveSurface] = useState<MobileSurface>(routeInit.initialSurface);
  const [excludedRoute, setExcludedRoute] = useState<string | null>(routeInit.excludedRoute);
  const [dayProfile, setDayProfile] = useState<DayProfile>('workday');
  // Read by the (stable) SQLite refresh callback so a day-profile change never re-runs the mount
  // effect, which used to rebuild the whole sql.js engine on every profile switch.
  const dayProfileRef = useRef<DayProfile>('workday');

  const engineRef = useRef<MobileSqliteEngine | null>(null);
  const [dbReady, setDbReady] = useState<boolean>(false);
  const [persistError, setPersistError] = useState<string | null>(null);

  // Domain state hydrated from 10-table SQLite
  const [projects, setProjects] = useState<MobileProjectRow[]>([]);
  const [tasks, setTasks] = useState<MobileTaskRow[]>([]);
  const [activeTimer, setActiveTimer] = useState<MobileTimeSessionRow | null>(null);
  const [routineStacks, setRoutineStacks] = useState<MobileRoutineStackView[]>([]);
  const [dailyCheckin, setDailyCheckin] = useState<MobileDailyCheckinRow | null>(null);
  const [offlinePhrases, setOfflinePhrases] = useState<MobileOfflinePhraseRow[]>([]);
  const [uplinkConfig, setUplinkConfig] = useState<MobileUplinkConfigRow>(DEFAULT_UPLINK_FALLBACK);
  const [outboxCount, setOutboxCount] = useState<number>(0);

  // Uplink & Companion runtime state
  const [simulatedOffline, setSimulatedOffline] = useState<boolean>(false);
  const [isProbingOrSyncing, setIsProbingOrSyncing] = useState<boolean>(false);
  const [lastProbeResult, setLastProbeResult] = useState<UplinkProbeResult | null>(null);
  const [lastSyncResult, setLastSyncResult] = useState<DeltaSyncResult | null>(null);

  const [offlineTriggerSignal, setOfflineTriggerSignal] = useState<number>(0);
  const [fieldPhraseIndex, setFieldPhraseIndex] = useState<number>(0);
  const [fieldAnimIndex, setFieldAnimIndex] = useState<number>(0);
  const prevSignalRef = useRef<number>(0);
  const simulatedOfflineRef = useRef<boolean>(false);
  // Every probe / delta sync goes through requestSync(), which runs at most one pass at a time.
  const syncInFlightRef = useRef<boolean>(false);
  const syncRunPromiseRef = useRef<Promise<void> | null>(null);
  const pendingSyncPlanRef = useRef<SyncPlan | null>(null);
  const [gatewayMode, setGatewayMode] = useState<'online' | 'offline_mock'>('online');
  const [chatMessages, setChatMessages] = useState<CompanionChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [undoActions, setUndoActions] = useState<CompanionUndoAction[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<CompanionApprovalRequest[]>([]);
  const [nudges, setNudges] = useState<CompanionNudge[]>([]);

  useEffect(() => {
    simulatedOfflineRef.current = simulatedOffline;
  }, [simulatedOffline]);

  useEffect(() => {
    dayProfileRef.current = dayProfile;
  }, [dayProfile]);

  const refreshStateFromSqlite = useCallback(
    (eng?: MobileSqliteEngine | null, profileOverride?: DayProfile) => {
      const target = eng ?? engineRef.current;
      // Never hydrate React state from an engine that has been closed or replaced.
      if (!target || target !== engineRef.current || target.isClosed()) return;
      const activeProf = profileOverride ?? dayProfileRef.current;
      setProjects(target.listProjects());
      setTasks(target.listTasks());
      setActiveTimer(target.getActiveTimer());
      setRoutineStacks(target.listRoutineStacks(activeProf));
      setDailyCheckin(target.getDailyCheckin());
      setOfflinePhrases(target.listOfflinePhrases());
      setUplinkConfig(target.getUplinkConfig());
      setOutboxCount(target.getOutboxMutations().length);
    },
    [],
  );

  const performSyncPass = useCallback(
    async (eng: MobileSqliteEngine, plan: SyncPlan) => {
      let probeRes: UplinkProbeResult | null = null;
      if (plan.probe) {
        probeRes = await probeAndVerifyUplink(eng);
        setLastProbeResult(probeRes);
        refreshStateFromSqlite(eng);
        if (!probeRes.online || simulatedOfflineRef.current) return;
      }
      const syncRes = await runDeltaSync(eng);
      setLastSyncResult(syncRes);
      refreshStateFromSqlite(eng);
      if (plan.fetchNudges) {
        const fetchedNudges = await fetchCompanionNudges({
          activeUrl: syncRes.activeUrl || probeRes?.activeUrl || '',
          decryptedPat: eng.getDecryptedPat(),
        });
        setNudges(fetchedNudges);
      }
    },
    [refreshStateFromSqlite],
  );

  /**
   * The single entry point for probing / delta-syncing. Passes never overlap: a request made while
   * one is running is merged into one follow-up pass that starts when the current pass ends (so a
   * reconciliation requested after an MCP action still observes the server state after it). Each
   * pass uses the engine that is current when it starts. Resolves once the queue has drained.
   */
  const requestSync = useCallback(
    (plan: SyncPlan): Promise<void> => {
      const queued = pendingSyncPlanRef.current;
      pendingSyncPlanRef.current = queued
        ? {
            probe: queued.probe || plan.probe,
            fetchNudges: queued.fetchNudges || plan.fetchNudges,
          }
        : plan;
      if (syncInFlightRef.current && syncRunPromiseRef.current) {
        return syncRunPromiseRef.current;
      }

      // Publish the in-flight promise before any pass code runs, so a request made from inside the
      // first synchronous stretch of a pass still joins this run instead of starting a second one.
      let finishRun: () => void = () => {};
      const run = new Promise<void>((resolve) => {
        finishRun = resolve;
      });
      syncRunPromiseRef.current = run;
      syncInFlightRef.current = true;
      setIsProbingOrSyncing(true);
      void (async () => {
        try {
          while (pendingSyncPlanRef.current) {
            const next = pendingSyncPlanRef.current;
            pendingSyncPlanRef.current = null;
            const eng = engineRef.current;
            if (!eng || eng.isClosed()) break;
            try {
              await performSyncPass(eng, next);
            } catch (err) {
              // A closed engine (app unmounted mid-sync) throws on every call; that is expected.
              if (!eng.isClosed()) {
                console.error('[hermes-mobile] uplink sync pass failed', err);
              }
            }
          }
        } finally {
          pendingSyncPlanRef.current = null;
          syncInFlightRef.current = false;
          setIsProbingOrSyncing(false);
          finishRun();
        }
      })();
      return run;
    },
    [performSyncPass],
  );

  /** Automatic catch-up (launch, network back online): skipped when a sync is already running. */
  const runRangeReconciliation = useCallback(async () => {
    const target = engineRef.current;
    if (!target || simulatedOfflineRef.current || syncInFlightRef.current) {
      return;
    }
    // CRITICAL: Make ZERO HTTP requests when PAT is unconfigured or simulated offline
    if (target.getUplinkConfig().encrypted_pat.trim().length === 0) {
      return;
    }
    await requestSync({ probe: true, fetchNudges: true });
  }, [requestSync]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = 'Personal Life Manager // MOBILE';
    }
  }, []);

  // Opens the SQLite engine exactly once per mount: every dependency below is a stable callback.
  useEffect(() => {
    let mounted = true;
    let ownedEngine: MobileSqliteEngine | null = null;
    let unsubscribePersistence: (() => void) | null = null;
    let nativeListenerHandle: { remove: () => Promise<void> } | null = null;

    MobileSqliteEngine.create()
      .then((eng) => {
        if (!mounted) {
          eng.close();
          return;
        }
        const previous = engineRef.current;
        if (previous && previous !== eng) {
          previous.close();
        }
        ownedEngine = eng;
        engineRef.current = eng;
        setPersistError(eng.getPersistenceError());
        unsubscribePersistence = eng.onPersistenceStatusChange((error) => {
          if (mounted) setPersistError(error);
        });
        setDbReady(true);
        refreshStateFromSqlite(eng);

        const cfg = eng.getUplinkConfig();
        if (
          cfg.encrypted_pat.trim().length > 0 &&
          cfg.uplink_status === 'online' &&
          !simulatedOfflineRef.current &&
          (typeof navigator === 'undefined' || navigator.onLine !== false)
        ) {
          void runRangeReconciliation();
        }

        if (eng.getNativePlatformInfo().isNative) {
          void Network.addListener('networkStatusChange', (status) => {
            if (!mounted || !engineRef.current) return;
            if (status.connected) {
              void runRangeReconciliation();
            } else {
              engineRef.current.saveUplinkConfig({ uplinkStatus: 'offline' });
              refreshStateFromSqlite(engineRef.current);
            }
          })
            .then((handle) => {
              if (!mounted) {
                void handle.remove().catch(() => {});
              } else {
                nativeListenerHandle = handle;
              }
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        console.error('[hermes-mobile] could not open the local SQLite database', err);
        if (!mounted) return;
        setPersistError(
          `SQLITE_OPEN_FAILED // ${err instanceof Error ? err.message : String(err)}`,
        );
        setDbReady(true);
      });

    const handlePopState = () => {
      const resolved = resolvePathnameRoute(window.location.pathname);
      setExcludedRoute(resolved.excludedRoute);
      setActiveSurface(resolved.initialSurface);
    };

    const handleWindowOnline = () => {
      if (!mounted || !engineRef.current || simulatedOfflineRef.current) return;
      void runRangeReconciliation();
    };

    const handleWindowOffline = () => {
      if (!mounted || !engineRef.current) return;
      engineRef.current.saveUplinkConfig({ uplinkStatus: 'offline' });
      refreshStateFromSqlite(engineRef.current);
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('online', handleWindowOnline);
    window.addEventListener('offline', handleWindowOffline);
    return () => {
      mounted = false;
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('online', handleWindowOnline);
      window.removeEventListener('offline', handleWindowOffline);
      if (nativeListenerHandle) {
        void nativeListenerHandle.remove().catch(() => {});
      }
      unsubscribePersistence?.();
      // Close the engine this mount opened: in-flight work still holding it can no longer persist a
      // snapshot over whatever a later engine writes.
      if (ownedEngine) {
        if (engineRef.current === ownedEngine) {
          engineRef.current = null;
        }
        ownedEngine.close();
      }
    };
  }, [refreshStateFromSqlite, runRangeReconciliation]);

  useEffect(() => {
    if (offlineTriggerSignal !== prevSignalRef.current) {
      prevSignalRef.current = offlineTriggerSignal;
      setFieldPhraseIndex((prev) => {
        if (offlinePhrases.length <= 1) return 0;
        const offset = 1 + Math.floor(Math.random() * (offlinePhrases.length - 1));
        return (prev + offset) % offlinePhrases.length;
      });
      setFieldAnimIndex((prev) => prev + 1);
    }
  }, [offlineTriggerSignal, offlinePhrases.length]);

  const fieldLedgeAnims: readonly CompanionAnimationHint[] = [
    'idle_ledge_sit',
    'read_grimoire',
    'wind_blink_loop',
    'cast_blue_flora',
    'sip_tea',
    'cozy_nap',
  ];
  const activeFieldPhrase =
    offlinePhrases.length > 0
      ? offlinePhrases[fieldPhraseIndex % offlinePhrases.length]
      : undefined;
  const activeFieldQuoteText =
    activeFieldPhrase?.phrase_text ?? 'Consistency is the most reliable magic.';
  const activeFieldAnim: CompanionAnimationHint =
    (activeFieldPhrase?.animation_hint as CompanionAnimationHint | null) ??
    fieldLedgeAnims[fieldAnimIndex % fieldLedgeAnims.length] ??
    'idle_ledge_sit';

  const isOnline = !simulatedOffline && uplinkConfig.uplink_status === 'online';
  const isSyncing = isProbingOrSyncing || uplinkConfig.uplink_status === 'syncing';

  const handleChangeDayProfile = (nextProfile: DayProfile) => {
    dayProfileRef.current = nextProfile;
    setDayProfile(nextProfile);
    if (engineRef.current) {
      setRoutineStacks(engineRef.current.listRoutineStacks(nextProfile));
    }
  };

  // =========================================================================
  // Routines Handlers (0ms SQLite + Outbox + Offline Frieren Trigger)
  // =========================================================================

  const handleToggleHabit = (routineItemId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.toggleRoutineItemLog(routineItemId);
    refreshStateFromSqlite(eng);
    if (!isOnline) {
      setOfflineTriggerSignal((prev) => prev + 1);
    }
  };

  const handleStepHabitValue = (routineItemId: string, delta: number) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.stepRoutineItemValue(routineItemId, delta);
    refreshStateFromSqlite(eng);
    if (!isOnline) {
      setOfflineTriggerSignal((prev) => prev + 1);
    }
  };

  const handleAddHabitItem = (routineId: string, title: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.createRoutineItem({ routineId, title });
    refreshStateFromSqlite(eng);
  };

  const handleSaveDailyCheckin = (input: {
    energyScore: number;
    moodScore: number;
    sleepHours: number;
    highlight: string;
  }) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.upsertDailyCheckin({
      dayProfileUsed: dayProfile,
      energyScore: input.energyScore,
      moodScore: input.moodScore,
      sleepHours: input.sleepHours,
      highlight: input.highlight,
    });
    refreshStateFromSqlite(eng);
  };

  // =========================================================================
  // Todos & Focus Timer Handlers (0ms SQLite + Outbox)
  // =========================================================================

  const handleQuickCaptureTodo = (rawText: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.createTaskFromQuickCapture(rawText);
    refreshStateFromSqlite(eng);
  };

  const handleToggleTask = (taskId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    const updated = eng.toggleTaskCompletion(taskId);
    refreshStateFromSqlite(eng);
    if (updated?.status === 'done' && !isOnline) {
      setOfflineTriggerSignal((prev) => prev + 1);
    }
  };

  const handleDeleteTask = (taskId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.deleteTask(taskId);
    refreshStateFromSqlite(eng);
  };

  const handleStartTimer = (taskId: string | null, mode: TimerMode) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.startFocusTimer({ taskId, timerMode: mode });
    refreshStateFromSqlite(eng);
  };

  const handleStopTimer = () => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.stopFocusTimer();
    refreshStateFromSqlite(eng);
  };

  // =========================================================================
  // Uplink & Delta Sync Handlers
  // =========================================================================

  const handleSaveUplinkOnly = (input: {
    primaryServerUrl: string;
    fallbackServerUrl: string;
    rawPat?: string;
  }) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.saveUplinkConfig({
      primaryServerUrl: input.primaryServerUrl,
      fallbackServerUrl: input.fallbackServerUrl,
      rawPat: input.rawPat,
    });
    refreshStateFromSqlite(eng);
  };

  const handleTestAndSaveUplink = async (input: {
    primaryServerUrl: string;
    fallbackServerUrl: string;
    rawPat?: string;
  }) => {
    const eng = engineRef.current;
    if (!eng) return;

    eng.saveUplinkConfig({
      primaryServerUrl: input.primaryServerUrl,
      fallbackServerUrl: input.fallbackServerUrl,
      rawPat: input.rawPat,
    });
    refreshStateFromSqlite(eng);

    await requestSync({ probe: true, fetchNudges: true });
  };

  const handleSyncNow = async () => {
    if (!engineRef.current || simulatedOffline) return;
    await requestSync({ probe: true, fetchNudges: false });
  };

  // =========================================================================
  // Companion Online SSE & Offline Phrase Handlers
  // =========================================================================

  const handleSendCompanionMessage = async (message: string) => {
    const eng = engineRef.current;
    if (!eng || !isOnline) return;

    const userMsg: CompanionChatMessage = {
      id: generateUuidV7(),
      role: 'user',
      content: message,
      createdAt: new Date().toISOString(),
    };
    const assistantMsgId = generateUuidV7();
    const initialAssistantMsg: CompanionChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '...',
      isStreaming: true,
    };

    setChatMessages((prev) => [...prev, userMsg, initialAssistantMsg]);
    setIsStreaming(true);

    try {
      const cfg = eng.getUplinkConfig();
      const pat = eng.getDecryptedPat();
      const result = await streamCompanionChat({
        activeUrl: cfg.active_server_url || cfg.primary_server_url,
        decryptedPat: pat,
        sessionKey: cfg.session_key,
        message,
        activeRoute: '/companion',
        callbacks: {
          onThinking: (thinking, mode) => {
            setGatewayMode(mode);
            setChatMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, thinkingText: thinking } : m)),
            );
          },
          onToken: (_delta, accumulated) => {
            setChatMessages((prev) =>
              prev.map((m) => (m.id === assistantMsgId ? { ...m, content: accumulated } : m)),
            );
          },
          onUndoAvailable: (undo) => {
            setUndoActions((prev) => [undo, ...prev]);
          },
          onApprovalRequired: (approval) => {
            setPendingApprovals((prev) => [approval, ...prev]);
          },
        },
      });

      setGatewayMode(result.gatewayMode);
      setChatMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: result.finalMessage,
                thinkingText: result.thinkingText || m.thinkingText,
                isStreaming: false,
              }
            : m,
        ),
      );

      // Reconcile any MCP tool changes via delta sync
      await requestSync({ probe: false, fetchNudges: false });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Chat stream failed';
      setChatMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? { ...m, content: `[UPLINK_INTERRUPTED] ${errMsg}`, isStreaming: false }
            : m,
        ),
      );
    } finally {
      setIsStreaming(false);
    }
  };

  const handleMcpUndo = async (undoId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    const cfg = eng.getUplinkConfig();
    const ok = await executeMcpUndo({
      activeUrl: cfg.active_server_url || cfg.primary_server_url,
      decryptedPat: eng.getDecryptedPat(),
      undoId,
    });
    if (ok) {
      setUndoActions((prev) =>
        prev.map((u) => (u.undoId === undoId ? { ...u, undone: true } : u)),
      );
      await requestSync({ probe: false, fetchNudges: false });
    }
  };

  const handleMcpApprove = async (
    approvalId: string,
    payloadJson?: Record<string, unknown> | string,
  ) => {
    const eng = engineRef.current;
    if (!eng) return;
    const cfg = eng.getUplinkConfig();
    const ok = await executeMcpApproval({
      activeUrl: cfg.active_server_url || cfg.primary_server_url,
      decryptedPat: eng.getDecryptedPat(),
      approvalId,
      decision: 'approve',
      payloadJson,
    });
    if (ok) {
      setPendingApprovals((prev) => prev.filter((a) => a.id !== approvalId));
      await requestSync({ probe: false, fetchNudges: false });
    }
  };

  const handleMcpReject = async (approvalId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    const cfg = eng.getUplinkConfig();
    const ok = await executeMcpApproval({
      activeUrl: cfg.active_server_url || cfg.primary_server_url,
      decryptedPat: eng.getDecryptedPat(),
      approvalId,
      decision: 'reject',
    });
    if (ok) {
      setPendingApprovals((prev) => prev.filter((a) => a.id !== approvalId));
    }
  };

  const handleDismissNudge = async (nudgeId: string) => {
    setNudges((prev) => prev.filter((n) => n.id !== nudgeId));
    const eng = engineRef.current;
    if (!eng || !isOnline) return;
    const cfg = eng.getUplinkConfig();
    await dismissCompanionNudge({
      activeUrl: cfg.active_server_url || cfg.primary_server_url,
      decryptedPat: eng.getDecryptedPat(),
      nudgeId,
    });
  };

  const handleAddOfflinePhrase = (phraseText: string, animationHint: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.createOfflinePhrase({ phraseText, triggerContext: 'any', animationHint });
    refreshStateFromSqlite(eng);
  };

  const handleDeleteOfflinePhrase = (id: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.deleteOfflinePhrase(id);
    refreshStateFromSqlite(eng);
  };

  return (
    <main
      data-testid="hermes-mobile-shell"
      data-db-ready={dbReady ? 'true' : 'false'}
      style={{
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        minHeight: '100vh',
        width: '100%',
        maxWidth: '100vw',
        overflowX: 'hidden',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        borderRadius: '0px',
      }}
    >
      {/* Top Tactical FUI Header Bar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          padding: '10px 12px',
          backgroundColor: FUI_TOKENS.bgPanel,
          borderBottom: `2px solid ${FUI_TOKENS.accentOrange}`,
          boxSizing: 'border-box',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            minWidth: 0,
            borderRadius: '0px',
          }}
        >
          <SystemApertureLogo
            size={28}
            status={isSyncing ? 'syncing' : isOnline ? 'online' : 'offline'}
            isThinking={isStreaming}
          />
          <span
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              color: FUI_TOKENS.inkStark,
              letterSpacing: '0.04em',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              borderRadius: '0px',
            }}
          >
            PERSONAL LIFE MANAGER // {activeSurface}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            flexShrink: 0,
            borderRadius: '0px',
          }}
        >
          <MicroAnimIcon variant="WIFI" size={16} active={isOnline || isSyncing} />
          <FuiBadge
            data-testid="mobile-header-uplink-badge"
            tone={isSyncing ? 'orange' : isOnline ? 'phosphor' : 'amber'}
          >
            {isSyncing
              ? 'ONLINE // SYNCING'
              : isOnline
                ? 'ONLINE // SYNCED'
                : `OFFLINE // QUEUED (${outboxCount})`}
          </FuiBadge>
        </div>
      </header>

      {/* Local persistence failure (e.g. localStorage quota exceeded): changes may not survive a restart */}
      {persistError && (
        <div
          data-testid="mobile-persist-error-banner"
          role="alert"
          style={{
            margin: '10px 12px 0 12px',
            padding: '8px 10px',
            backgroundColor: FUI_TOKENS.bgPanel,
            border: `1px solid ${FUI_TOKENS.accentVermilion}`,
            color: FUI_TOKENS.accentVermilion,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            wordBreak: 'break-word',
            borderRadius: '0px',
          }}
        >
          [STORAGE_WRITE_FAILED // LOCAL CHANGES MAY NOT SURVIVE A RESTART] {persistError}
        </div>
      )}

      {/* Excluded Desktop Route Guard Banner (T2-F33) */}
      {excludedRoute && (
        <div
          data-testid="out-of-mobile-scope-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            margin: '10px 12px 0 12px',
            padding: '8px 10px',
            backgroundColor: FUI_TOKENS.bgPanel,
            border: `1px solid ${FUI_TOKENS.accentOrange}`,
            color: FUI_TOKENS.accentOrange,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          <span>
            [OUT_OF_MOBILE_SCOPE // ROUTE_EXCLUDED_ON_COMPANION: {excludedRoute}]
          </span>
          <FuiButton
            size="sm"
            variant="secondary"
            data-testid="dismiss-excluded-route-btn"
            onClick={() => setExcludedRoute(null)}
          >
            DISMISS
          </FuiButton>
        </div>
      )}

      {/* Active Surface Body */}
      <div
        style={{
          flex: 1,
          padding: '12px',
          boxSizing: 'border-box',
          width: '100%',
          maxWidth: '100%',
          overflowX: 'hidden',
          borderRadius: '0px',
        }}
      >
        {(activeSurface === 'ROUTINES' || activeSurface === 'TODOS') && (
          <div
            data-testid="mobile-companion-motivation-strip"
            style={{
              marginBottom: '12px',
              maxWidth: '100%',
              overflow: 'hidden',
              boxSizing: 'border-box',
              borderRadius: '0px',
            }}
          >
            <CompanionStage
              mode="ledge"
              data-testid="mobile-frieren-ledge"
              scale={2}
              ledgePositionPct={80}
              animation={activeFieldAnim}
              nudges={isOnline ? nudges : []}
              onOpenChange={() => {
                if (isOnline) {
                  setActiveSurface('COMPANION');
                } else {
                  setOfflineTriggerSignal((prev) => prev + 1);
                }
              }}
            />
            <button
              type="button"
              data-testid="mobile-field-motivation-btn"
              onClick={() => {
                if (isOnline) {
                  setActiveSurface('COMPANION');
                } else {
                  setOfflineTriggerSignal((prev) => prev + 1);
                }
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                width: '100%',
                boxSizing: 'border-box',
                padding: '8px 10px',
                textAlign: 'left',
                backgroundColor: FUI_TOKENS.bgPanel,
                border: `1px solid ${FUI_TOKENS.borderHairline}`,
                borderTop: 'none',
                color: FUI_TOKENS.inkStark,
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                cursor: 'pointer',
                borderRadius: '0px',
              }}
            >
              <span
                style={{
                  fontSize: '12px',
                  fontWeight: 700,
                  color: isOnline ? FUI_TOKENS.accentPhosphor : FUI_TOKENS.accentAmber,
                  borderRadius: '0px',
                }}
              >
                {isOnline
                  ? '[● FRIEREN // UPLINK_ACTIVE — TAP FOR LIVE CHAT]'
                  : '[◌ FRIEREN // FIELD_MOTIVATION — TAP FOR QUOTE]'}
              </span>
              <span
                data-testid="mobile-field-motivation-quote"
                style={{
                  fontSize: '12px',
                  color: FUI_TOKENS.inkStark,
                  whiteSpace: 'normal',
                  wordBreak: 'break-word',
                  borderRadius: '0px',
                }}
              >
                {activeFieldQuoteText}
              </span>
            </button>
          </div>
        )}

        {activeSurface === 'ROUTINES' && (
          <RoutinesSurface
            dayProfile={dayProfile}
            onChangeDayProfile={handleChangeDayProfile}
            stacks={routineStacks}
            dailyCheckin={dailyCheckin}
            onToggleHabit={handleToggleHabit}
            onStepHabitValue={handleStepHabitValue}
            onAddHabitItem={handleAddHabitItem}
            onSaveDailyCheckin={handleSaveDailyCheckin}
          />
        )}

        {activeSurface === 'TODOS' && (
          <TodosSurface
            tasks={tasks}
            projects={projects}
            activeTimer={activeTimer}
            onQuickCapture={handleQuickCaptureTodo}
            onToggleTask={handleToggleTask}
            onDeleteTask={handleDeleteTask}
            onStartTimer={handleStartTimer}
            onStopTimer={handleStopTimer}
          />
        )}

        {activeSurface === 'COMPANION' && (
          <CompanionSurface
            isOnline={isOnline}
            gatewayMode={gatewayMode}
            sessionKey={uplinkConfig.session_key}
            offlinePhrases={offlinePhrases}
            queuedMutationsCount={outboxCount}
            offlineTriggerSignal={offlineTriggerSignal}
            messages={chatMessages}
            isStreaming={isStreaming}
            undoActions={undoActions}
            pendingApprovals={pendingApprovals}
            nudges={nudges}
            onSendMessage={(msg) => {
              void handleSendCompanionMessage(msg);
            }}
            onUndo={(id) => {
              void handleMcpUndo(id);
            }}
            onApprove={(id, payload) => {
              void handleMcpApprove(id, payload);
            }}
            onReject={(id) => {
              void handleMcpReject(id);
            }}
            onDismissNudge={(id) => {
              void handleDismissNudge(id);
            }}
            onAddOfflinePhrase={handleAddOfflinePhrase}
            onDeleteOfflinePhrase={handleDeleteOfflinePhrase}
            onTriggerOfflineMotivation={() => setOfflineTriggerSignal((prev) => prev + 1)}
          />
        )}

        {activeSurface === 'UPLINK_CONFIG' && (
          <UplinkConfigSurface
            config={uplinkConfig}
            outboxCount={outboxCount}
            simulatedOffline={simulatedOffline}
            isProbingOrSyncing={isProbingOrSyncing}
            lastProbeResult={lastProbeResult}
            lastSyncResult={lastSyncResult}
            onTestAndSaveUplink={handleTestAndSaveUplink}
            onSaveUplinkOnly={handleSaveUplinkOnly}
            onSyncNow={handleSyncNow}
            onToggleSimulatedOffline={() => {
              const nextOffline = !simulatedOffline;
              simulatedOfflineRef.current = nextOffline;
              setSimulatedOffline(nextOffline);
              if (!nextOffline) {
                void runRangeReconciliation();
              }
            }}
          />
        )}
      </div>

      {/* Persistent Active Focus Timer Dock (rendered above bottom nav when timer is active) */}
      {activeTimer && activeSurface !== 'TODOS' && (
        <div
          data-testid="persistent-mobile-timer-dock"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '8px 12px',
            backgroundColor: FUI_TOKENS.bgPanel,
            borderTop: `1px solid ${FUI_TOKENS.accentPhosphor}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.accentPhosphor,
            borderRadius: '0px',
          }}
        >
          <span>[⏱ FOCUS_ACTIVE // {activeTimer.timer_mode.toUpperCase()}]</span>
          <FuiButton size="sm" variant="danger" onClick={handleStopTimer}>
            ■ STOP
          </FuiButton>
        </div>
      )}

      {/* Bottom 4-Tab Mobile Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: '4px',
          padding: '8px 10px',
          backgroundColor: FUI_TOKENS.bgPanel,
          borderTop: `1px solid ${FUI_TOKENS.accentOrange}`,
          boxSizing: 'border-box',
          borderRadius: '0px',
        }}
      >
        {ALLOWED_MOBILE_SURFACES.map((surface) => {
          const isCurrent = activeSurface === surface;
          return (
            <button
              key={surface}
              type="button"
              data-tab={TAB_DATA_MAP[surface]}
              data-testid={`mobile-tab-${surface.toLowerCase()}`}
              aria-current={isCurrent ? 'page' : undefined}
              onClick={() => setActiveSurface(surface)}
              style={{
                fontSize: '12px',
                fontFamily: FUI_TOKENS.fontMono,
                fontWeight: 700,
                padding: '10px 4px',
                backgroundColor: isCurrent ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
                color: isCurrent ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                border: `1px solid ${
                  isCurrent ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline
                }`,
                cursor: 'pointer',
                textAlign: 'center',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                borderRadius: '0px',
              }}
            >
              {surface}
            </button>
          );
        })}
      </nav>
    </main>
  );
}
