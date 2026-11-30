import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { GALLERY_CREDITS_QUERY_KEY, GALLERY_JOBS_QUERY_KEY, GALLERY_QUERY_KEY, createGalleryJobs, galleryErrorMessage } from '../../config';
import {
  assignKnightLook,
  createAgent,
  createAgentTrigger,
  deleteAgent,
  deleteAgentTrigger,
  demoteAgent,
  getAgent,
  listAgentTriggers,
  promoteAgent,
  updateAgent,
  type CreateAgentTriggerPayload,
  normalizeGender,
  normalizeKnightArchetype,
  type KnightPayload,
} from '../api';
import type { KnightDraft } from '../guildTypes';
import type { ForgeSubmitOptions } from '../components/KnightForgeModal';
import { GUILD_STATE_KEY } from './useGuildData';
import { errorText, useGuildNotify } from './useGuildActions';

export interface ForgeState {
  open: boolean;
  mode: 'create' | 'edit';
  knightId: string | null;
  draft: KnightDraft | null;
}

/** Forge open/close plus every write it makes (agent CRUD, triggers, promote / demote). */
export function useForge(onCreated?: (id: string) => void) {
  const queryClient = useQueryClient();
  const notify = useGuildNotify();
  const [forge, setForge] = useState<ForgeState>({ open: false, mode: 'create', knightId: null, draft: null });
  const [submitting, setSubmitting] = useState(false);

  const agentQuery = useQuery({
    queryKey: ['agents', 'detail', forge.knightId],
    enabled: forge.open && forge.mode === 'edit' && Boolean(forge.knightId),
    queryFn: () => getAgent(forge.knightId!),
  });
  const triggersQuery = useQuery({
    queryKey: ['agent-triggers', forge.knightId],
    enabled: forge.open && forge.mode === 'edit' && Boolean(forge.knightId),
    queryFn: async () => {
      try {
        return await listAgentTriggers(forge.knightId!);
      } catch {
        return [];
      }
    },
  });

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: GUILD_STATE_KEY });
    void queryClient.invalidateQueries({ queryKey: ['agents'] });
    void queryClient.invalidateQueries({ queryKey: ['agent-triggers'] });
  }, [queryClient]);

  const openCreate = useCallback((draft: KnightDraft | null = null) => setForge({ open: true, mode: 'create', knightId: null, draft }), []);
  const openEdit = useCallback((knightId: string) => setForge({ open: true, mode: 'edit', knightId, draft: null }), []);
  const close = useCallback(() => setForge((f) => ({ ...f, open: false, draft: null })), []);

  /** Gallery side of a forge save: dress the knight in the picked look, queue a new look. Never throws. */
  const applyLook = useCallback(
    async (agentId: string, name: string, payload: KnightPayload, options: ForgeSubmitOptions): Promise<string | null> => {
      let problem: string | null = null;
      if (options.lookAssetId !== undefined) {
        try {
          await assignKnightLook(agentId, options.lookAssetId);
        } catch (e) {
          problem = `${name} saved, but the look was refused: ${errorText(e)}`;
        }
        void queryClient.invalidateQueries({ queryKey: GALLERY_QUERY_KEY });
      }
      if (options.generateLook) {
        try {
          await createGalleryJobs({
            count: 1,
            kind: 'knight',
            archetype: normalizeKnightArchetype(payload.knight_archetype),
            gender: normalizeGender(payload.gender),
            assign_to_agent_id: agentId,
          });
        } catch (e) {
          problem = `${name} forged, but no new look was queued: ${galleryErrorMessage(e)}`;
        }
        void queryClient.invalidateQueries({ queryKey: GALLERY_JOBS_QUERY_KEY });
        void queryClient.invalidateQueries({ queryKey: GALLERY_CREDITS_QUERY_KEY });
      }
      return problem;
    },
    [queryClient],
  );

  const submit = useCallback(
    async (payload: KnightPayload, options: ForgeSubmitOptions) => {
      setSubmitting(true);
      try {
        if (forge.mode === 'edit' && forge.knightId) {
          const { slug: _slug, ...patch } = payload;
          await updateAgent(forge.knightId, patch);
          const lookProblem = await applyLook(forge.knightId, payload.name, payload, options);
          if (lookProblem) notify(lookProblem, true);
          else notify(`${payload.name} reforged.`);
        } else {
          const created = await createAgent(payload);
          const lookProblem = await applyLook(created.id, payload.name, payload, options);
          if (lookProblem) notify(lookProblem, true);
          for (const t of options.pendingTriggers) {
            try {
              await createAgentTrigger(created.id, t);
            } catch {
              notify(`${payload.name} forged, but a trigger was refused.`, true);
            }
          }
          if (options.champion) {
            try {
              await promoteAgent(created.id);
              if (!lookProblem) notify(`◆ ${payload.name} joins the guild as a champion.`);
            } catch (e) {
              notify(`${payload.name} forged, but the promotion failed: ${errorText(e)}`, true);
            }
          } else if (!lookProblem) {
            notify(
              options.generateLook
                ? `${payload.name} joins the guild. Its new look is pending review in Config › GALLERY.`
                : `${payload.name} joins the guild.`,
            );
          }
          onCreated?.(created.id);
        }
        setForge((f) => ({ ...f, open: false, draft: null }));
      } catch (e) {
        notify(`Forge failed: ${errorText(e)}`, true);
      } finally {
        setSubmitting(false);
        refresh();
      }
    },
    [forge.mode, forge.knightId, notify, onCreated, refresh, applyLook],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await deleteAgent(id);
        notify('Knight dismissed.');
        setForge((f) => ({ ...f, open: false }));
      } catch (e) {
        notify(`Could not dismiss: ${errorText(e)}`, true);
      } finally {
        refresh();
      }
    },
    [notify, refresh],
  );

  const addTrigger = useCallback(
    async (id: string, t: CreateAgentTriggerPayload) => {
      try {
        await createAgentTrigger(id, t);
        notify('Trigger added.');
      } catch (e) {
        notify(`Trigger refused: ${errorText(e)}`, true);
      } finally {
        refresh();
      }
    },
    [notify, refresh],
  );

  const removeTrigger = useCallback(
    async (id: string, triggerId: string) => {
      try {
        await deleteAgentTrigger(id, triggerId);
      } catch (e) {
        notify(`Could not delete the trigger: ${errorText(e)}`, true);
      } finally {
        refresh();
      }
    },
    [notify, refresh],
  );

  const rank = useCallback(
    async (id: string, kind: 'promote' | 'demote') => {
      try {
        await (kind === 'promote' ? promoteAgent(id) : demoteAgent(id));
        notify(kind === 'promote' ? '◆ Promoted to champion: its profile is ready.' : 'Demoted: the profile was archived.');
      } catch (e) {
        notify(`${kind === 'promote' ? 'Promotion' : 'Demotion'} failed: ${errorText(e)}`, true);
      } finally {
        refresh();
        void queryClient.invalidateQueries({ queryKey: ['agents', 'detail', id] });
      }
    },
    [notify, refresh, queryClient],
  );

  return {
    forge,
    openCreate,
    openEdit,
    close,
    submitting,
    agent: agentQuery.data ?? null,
    agentLoading: agentQuery.isLoading,
    triggers: triggersQuery.data ?? [],
    submit,
    remove,
    addTrigger,
    removeTrigger,
    promote: (id: string) => rank(id, 'promote'),
    demote: (id: string) => rank(id, 'demote'),
  };
}
