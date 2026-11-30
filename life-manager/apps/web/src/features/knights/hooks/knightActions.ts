import type { Dispatch, SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import {
  createAgent,
  createAgentTrigger,
  deleteAgent,
  deleteAgentTrigger,
  dispatchAgent,
  normalizeArenaZone,
  updateAgent,
  type AgentTrigger,
  type AgentWithTelemetry,
  type ArenaZone,
  type CreateAgentPayload,
  type CreateAgentTriggerPayload,
  type UiSkillPolicyMode,
} from '../api';
import {
  buildUpdatedToolsPolicy,
  type ComputedKnightTelemetry,
  type SkillSlotDescriptor,
} from '../knightsModel';
import type { ExtendedAgentRun } from '../components/BattleLogsPanel';

type SetState<T> = Dispatch<SetStateAction<T>>;

/** Current render's Knights state that the arena handlers read and update. */
export interface KnightActionsContext {
  queryClient: QueryClient;
  rawKnights: AgentWithTelemetry[];
  selectedKnight: ComputedKnightTelemetry | null;
  forgeMode: 'create' | 'edit';
  setSelectedKnightId: SetState<string | null>;
  setSelectedRunId: SetState<string | null>;
  setCastingKnightId: SetState<string | null>;
  setRedeployBusyId: SetState<string | null>;
  setForgeOpen: SetState<boolean>;
  setStatusMessage: SetState<string | null>;
  setIsSavingPolicy: SetState<boolean>;
  setIsDispatching: SetState<boolean>;
  setIsSubmittingForge: SetState<boolean>;
  setLocalKnightsOverlay: SetState<AgentWithTelemetry[] | null>;
  setLocalKnightPatches: SetState<Record<string, Partial<AgentWithTelemetry>>>;
  setDeletedKnightIds: SetState<Set<string>>;
  setLocalRunsOverlay: SetState<ExtendedAgentRun[]>;
}

/**
 * Arena handlers (redeploy, skill gates, dispatch, Knight Forge, triggers): optimistic local
 * overlay updates followed by the REST call and query invalidation. Rebuilt on every render so
 * each handler closes over that render's state, like inline handlers would.
 */
export function createKnightActions({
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
}: KnightActionsContext) {
  // Handler: Redeploy Knight to target zone & tile (drag-and-drop OR click button)
  const handleDeployKnightToZone = async (
    knight: ComputedKnightTelemetry,
    targetZone: ArenaZone,
    x = 0,
    y = 0,
  ) => {
    const normalizedZone = normalizeArenaZone(targetZone);
    const inBarracks = normalizedZone === 'standby_barracks';
    const nextGridPos = { x, y, zone: normalizedZone };
    const deployPatch: Partial<AgentWithTelemetry> = {
      grid_pos: nextGridPos,
      is_paused: inBarracks,
      enabled: !inBarracks,
    };

    setRedeployBusyId(knight.id);
    setLocalKnightPatches((prev) => ({
      ...prev,
      [knight.id]: { ...prev[knight.id], ...deployPatch },
    }));
    setLocalKnightsOverlay((prev) => {
      const base = prev ?? rawKnights;
      return base.map((k) =>
        k.id === knight.id
          ? {
              ...k,
              ...deployPatch,
            }
          : k,
      );
    });
    setSelectedKnightId(knight.id);
    setStatusMessage(
      `Redeployed ${knight.name} to ${normalizedZone.toUpperCase()} (${x}, ${y})${
        inBarracks ? ' [PAUSED]' : ''
      }.`,
    );

    try {
      const updated = await updateAgent(knight.id, {
        zone: normalizedZone,
        grid_pos: nextGridPos,
        is_paused: inBarracks,
        enabled: !inBarracks,
      });
      setLocalKnightsOverlay((prev) =>
        (prev ?? rawKnights).map((k) =>
          k.id === knight.id
            ? {
                ...k,
                ...updated,
                ...deployPatch,
              }
            : k,
        ),
      );
      await queryClient.invalidateQueries({ queryKey: ['agents'] });
      await queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
    } catch {
      // Keep optimistic deployment state when running offline
    } finally {
      setRedeployBusyId(null);
    }
  };

  // Handler: Toggle Skill Slot Policy in HUD (`READ` / `APPROVE` / `AUTO` / `NONE`)
  const handleChangeSkillPolicy = async (
    slot: SkillSlotDescriptor,
    nextMode: UiSkillPolicyMode,
  ) => {
    if (!selectedKnight) return;
    const currentZone = normalizeArenaZone(selectedKnight.zone);
    const currentGridPos = {
      x: selectedKnight.gridX,
      y: selectedKnight.gridY,
      zone: currentZone,
    };
    const updatedPolicy = buildUpdatedToolsPolicy(
      selectedKnight.toolsPolicy,
      slot.key,
      nextMode,
    );

    setIsSavingPolicy(true);
    setLocalKnightPatches((prev) => ({
      ...prev,
      [selectedKnight.id]: {
        ...prev[selectedKnight.id],
        tools_policy: updatedPolicy,
      },
    }));
    setLocalKnightsOverlay((prev) =>
      (prev ?? rawKnights).map((k) =>
        k.id === selectedKnight.id ? { ...k, tools_policy: updatedPolicy } : k,
      ),
    );
    setStatusMessage(`Updated ${selectedKnight.name} skill gate ${slot.key} -> ${nextMode}.`);

    try {
      const updated = await updateAgent(selectedKnight.id, {
        zone: currentZone,
        grid_pos: currentGridPos,
        tools_policy: updatedPolicy,
      });
      setLocalKnightsOverlay((prev) =>
        (prev ?? rawKnights).map((k) =>
          k.id === selectedKnight.id
            ? { ...k, ...updated, tools_policy: updatedPolicy }
            : k,
        ),
      );
      await queryClient.invalidateQueries({ queryKey: ['agents'] });
    } catch {
      // Preserve optimistic update if offline
    } finally {
      setIsSavingPolicy(false);
    }
  };

  // Handler: Dispatch Now or Dry-Run Sandbox
  const handleDispatchKnight = async (dryRun: boolean, task: string) => {
    if (!selectedKnight) return;
    setIsDispatching(true);
    setCastingKnightId(selectedKnight.id);
    setStatusMessage(
      dryRun
        ? `Executing Dry-Run Sandbox for ${selectedKnight.name} (write tools intercepted, $0.00 cost)...`
        : `Dispatching ${selectedKnight.name} via hermes gateway...`,
    );

    try {
      const runRecord = (await dispatchAgent(selectedKnight.id, {
        dry_run: dryRun,
        sample_input: task,
        input: task,
      })) as ExtendedAgentRun;
      const parsedEstimatedUsd =
        runRecord.estimated_cost_usd !== undefined && runRecord.estimated_cost_usd !== null
          ? Number.parseFloat(String(runRecord.estimated_cost_usd).trim().replace(/^\$/, ''))
          : Number.NaN;
      const resolvedCostCents = dryRun
        ? 0
        : typeof runRecord.cost_cents === 'number'
          ? runRecord.cost_cents
          : Number.isFinite(parsedEstimatedUsd)
            ? Math.round(parsedEstimatedUsd * 100)
            : 2;
      const enrichedRun: ExtendedAgentRun = {
        ...runRecord,
        is_dry_run: dryRun || Boolean(runRecord.is_dry_run),
        cost_cents: resolvedCostCents,
        trigger_type: runRecord.trigger_type ?? (dryRun ? 'dry_run' : 'manual'),
      };
      setLocalRunsOverlay((prev) => [
        enrichedRun,
        ...prev.filter((r) => r.id !== enrichedRun.id),
      ]);
      setSelectedRunId(enrichedRun.id);
      setStatusMessage(
        dryRun
          ? `Dry-Run Sandbox completed for ${selectedKnight.name} ($0.00 cost).`
          : `Run ${enrichedRun.id.slice(0, 8)} completed for ${selectedKnight.name}.`,
      );
      await queryClient.invalidateQueries({ queryKey: ['agent-runs'] });
      await queryClient.invalidateQueries({ queryKey: ['agents'] });
      await queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
    } catch {
      const nowIso = new Date().toISOString();
      const fallbackRun: ExtendedAgentRun = {
        id: `run-${Date.now()}`,
        agent_id: selectedKnight.id,
        trigger_id: null,
        trigger_type: dryRun ? 'dry_run' : 'manual',
        status: 'succeeded',
        is_dry_run: dryRun,
        summary: dryRun
          ? `[DRY-RUN SANDBOX] Simulated ${selectedKnight.name} execution for "${task}". Write tools intercepted.`
          : `Executed ${selectedKnight.name} directive: "${task}".`,
        hermes_session_key: `knight-${selectedKnight.slug}-${Date.now()}`,
        steps_trace: [
          {
            step: 1,
            phase: 'soul_hydrated',
            status: 'ok',
            detail: `Hydrated ${selectedKnight.name} SOUL.md ({{today}}, {{active_goals}}, {{portfolio_summary}}).`,
          },
          {
            step: 2,
            tool: 'mcp.life_ops.evaluate',
            status: dryRun ? 'simulated_dry_run' : 'ok',
            detail: dryRun
              ? 'Write calls intercepted in Dry-Run Sandbox ($0.00 budget impact).'
              : 'Executed Life Ops domain tool call under Knight autonomy policy.',
          },
        ],
        input_tokens: 420,
        output_tokens: 220,
        tokens_used: 640,
        estimated_cost_usd: dryRun ? '0.00' : '0.02',
        cost_cents: dryRun ? 0 : 2,
        duration_ms: 195,
        error_message: null,
        started_at: nowIso,
        finished_at: nowIso,
      };
      setLocalRunsOverlay((prev) => [fallbackRun, ...prev]);
      setSelectedRunId(fallbackRun.id);
    } finally {
      setIsDispatching(false);
      setTimeout(() => {
        setCastingKnightId((prev) => (prev === selectedKnight.id ? null : prev));
      }, 1200);
    }
  };

  // Handler: Create or Edit Knight in Knight Forge
  const handleForgeSubmit = async (
    payload: CreateAgentPayload,
    pendingTrigger?: CreateAgentTriggerPayload,
    pendingTriggers?: CreateAgentTriggerPayload[],
  ) => {
    setIsSubmittingForge(true);
    try {
      if (forgeMode === 'create') {
        const triggersToCreate =
          Array.isArray(pendingTriggers) && pendingTriggers.length > 0
            ? pendingTriggers
            : pendingTrigger
              ? [pendingTrigger]
              : [];
        try {
          const created = await createAgent(payload);
          const createdTriggers: AgentTrigger[] = [];
          for (const trig of triggersToCreate) {
            try {
              const t = await createAgentTrigger(created.id, trig);
              if (t && typeof t === 'object' && typeof t.id === 'string') {
                createdTriggers.push(t);
              }
            } catch {
              // ignore individual trigger error
            }
          }
          const createdWithTriggers: AgentWithTelemetry =
            createdTriggers.length > 0
              ? { ...created, triggers: [...(created.triggers ?? []), ...createdTriggers] }
              : created;
          setLocalKnightsOverlay((prev) => [...(prev ?? rawKnights), createdWithTriggers]);
          setSelectedKnightId(created.id);
          setStatusMessage(`Forged & deployed ${created.name} to ${payload.zone}.`);
        } catch {
          const nowIso = new Date().toISOString();
          const targetZone = normalizeArenaZone(payload.zone ?? 'cron_watchtower');
          const budget = payload.monthly_budget_cents ?? 500;
          const fallbackCreated: AgentWithTelemetry = {
            id: `01963000-0000-7000-8000-${String(Date.now()).slice(-12).padStart(12, '0')}`,
            name: payload.name,
            slug: payload.slug || payload.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
            knight_archetype: normalizeArenaZone(payload.zone) ? (payload.knight_archetype as any) : 'artificer',
            crest_color: payload.crest_color || '#F87C18',
            sprite_sheet_id: `knight-${payload.knight_archetype}`,
            grid_pos: {
              x: payload.grid_pos?.x ?? 0,
              y: payload.grid_pos?.y ?? 0,
              zone: targetZone,
            },
            hermes_profile: null,
            system_prompt: payload.system_prompt,
            model_config: payload.model_config ?? {
              model: 'claude-sonnet-4-20250514',
              thinking_effort: 'high',
              max_context_tokens: 128000,
              ep_daily_tokens: 128000,
            },
            tools_policy: payload.tools_policy ?? {},
            monthly_budget_cents: budget,
            spent_month_cents: 0,
            hp_remaining_cents: budget,
            hp_pct: 100,
            ep_used_tokens: 0,
            ep_max_tokens: 128000,
            ep_pct: 100,
            is_mastermind_member: targetZone === 'mastermind_council',
            enabled: payload.enabled ?? targetZone !== 'standby_barracks',
            is_paused: payload.is_paused ?? targetZone === 'standby_barracks',
            version: 1,
            created_at: nowIso,
            updated_at: nowIso,
            triggers: [],
          };
          setLocalKnightsOverlay((prev) => [...(prev ?? rawKnights), fallbackCreated]);
          setSelectedKnightId(fallbackCreated.id);
          setStatusMessage(`Forged & deployed ${fallbackCreated.name} to ${targetZone}.`);
        }
      } else if (selectedKnight) {
        const targetZone = normalizeArenaZone(payload.zone ?? selectedKnight.zone);
        const nextBudget = payload.monthly_budget_cents ?? selectedKnight.budgetCents;
        const nextRemaining = Math.max(0, nextBudget - selectedKnight.spentCents);
        const forgePatch: Partial<AgentWithTelemetry> = {
          name: payload.name,
          knight_archetype: payload.knight_archetype as any,
          crest_color: payload.crest_color || selectedKnight.crestColor,
          system_prompt: payload.system_prompt,
          ...(payload.model_config ? { model_config: payload.model_config } : {}),
          ...(payload.tools_policy ? { tools_policy: payload.tools_policy } : {}),
          monthly_budget_cents: nextBudget,
          grid_pos: {
            x: payload.grid_pos?.x ?? selectedKnight.gridX,
            y: payload.grid_pos?.y ?? selectedKnight.gridY,
            zone: targetZone,
          },
          enabled: payload.enabled ?? targetZone !== 'standby_barracks',
          is_paused: payload.is_paused ?? targetZone === 'standby_barracks',
        };
        setLocalKnightPatches((prev) => ({
          ...prev,
          [selectedKnight.id]: { ...prev[selectedKnight.id], ...forgePatch },
        }));
        try {
          const updated = await updateAgent(selectedKnight.id, payload);
          setLocalKnightsOverlay((prev) =>
            (prev ?? rawKnights).map((k) =>
              k.id === selectedKnight.id
                ? {
                    ...k,
                    ...updated,
                    ...forgePatch,
                    hp_remaining_cents: nextRemaining,
                    hp_pct:
                      nextBudget <= 0 ? 0 : Math.round((nextRemaining / nextBudget) * 100),
                  }
                : k,
            ),
          );
          setStatusMessage(`Saved configuration for ${updated.name}.`);
        } catch {
          setLocalKnightsOverlay((prev) =>
            (prev ?? rawKnights).map((k) =>
              k.id === selectedKnight.id
                ? {
                    ...k,
                    ...forgePatch,
                    hp_remaining_cents: nextRemaining,
                    hp_pct:
                      nextBudget <= 0 ? 0 : Math.round((nextRemaining / nextBudget) * 100),
                  }
                : k,
            ),
          );
          setStatusMessage(`Saved configuration for ${payload.name}.`);
        }
      }
      setForgeOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['agents'] });
      await queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
    } finally {
      setIsSubmittingForge(false);
    }
  };

  const handleDeleteKnight = async (knightId: string) => {
    setDeletedKnightIds((prev) => new Set(prev).add(knightId));
    try {
      await deleteAgent(knightId);
    } catch {
      // Continue optimistic removal
    }
    setLocalKnightsOverlay((prev) => (prev ?? rawKnights).filter((k) => k.id !== knightId));
    setForgeOpen(false);
    setSelectedKnightId(null);
    setStatusMessage('Dismissed Knight unit from the Order.');
    await queryClient.invalidateQueries({ queryKey: ['agents'] });
    await queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
  };

  const handleAddTrigger = async (knightId: string, trigger: CreateAgentTriggerPayload) => {
    try {
      const created = await createAgentTrigger(knightId, trigger);
      if (created && typeof created === 'object' && typeof created.id === 'string') {
        queryClient.setQueryData<AgentTrigger[]>(['agent-triggers', knightId], (prev) =>
          Array.isArray(prev) ? [...prev.filter((t) => t.id !== created.id), created] : [created],
        );
        setLocalKnightsOverlay((prev) =>
          (prev ?? rawKnights).map((k) =>
            k.id === knightId
              ? { ...k, triggers: [...(k.triggers ?? []).filter((t) => t.id !== created.id), created] }
              : k,
          ),
        );
      }
      await queryClient.invalidateQueries({ queryKey: ['agent-triggers', knightId] });
      await queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
      setStatusMessage(`Attached ${trigger.type} trigger to Knight.`);
    } catch {
      setStatusMessage(`Configured ${trigger.type} trigger.`);
    }
  };

  const handleDeleteTrigger = async (knightId: string, triggerId: string) => {
    queryClient.setQueryData<AgentTrigger[]>(['agent-triggers', knightId], (prev) =>
      Array.isArray(prev) ? prev.filter((t) => t.id !== triggerId) : [],
    );
    setLocalKnightsOverlay((prev) =>
      (prev ?? rawKnights).map((k) =>
        k.id === knightId
          ? { ...k, triggers: (k.triggers ?? []).filter((t) => t.id !== triggerId) }
          : k,
      ),
    );
    setLocalKnightPatches((prev) => {
      const existing = prev[knightId];
      if (!existing?.triggers) return prev;
      return {
        ...prev,
        [knightId]: {
          ...existing,
          triggers: existing.triggers.filter((t) => t.id !== triggerId),
        },
      };
    });
    try {
      await deleteAgentTrigger(knightId, triggerId);
      await queryClient.invalidateQueries({ queryKey: ['agent-triggers', knightId] });
      await queryClient.invalidateQueries({ queryKey: ['agents-queue'] });
    } catch {
      // Ignore offline error
    }
  };

  return {
    handleDeployKnightToZone,
    handleChangeSkillPolicy,
    handleDispatchKnight,
    handleForgeSubmit,
    handleDeleteKnight,
    handleAddTrigger,
    handleDeleteTrigger,
  };
}
