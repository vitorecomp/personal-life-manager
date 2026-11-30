import { createContext, useCallback, useContext, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GUILD_APPROVALS_KEY, GUILD_STATE_KEY } from './useGuildData';

export type GuildNotify = (message: string, error?: boolean) => void;

/** The API's own message when it sent one (`{error, message}`), else the error text. */
export function errorText(e: unknown): string {
  const body = (e as { body?: { message?: unknown } } | null)?.body;
  if (body && typeof body.message === 'string' && body.message.trim()) return body.message;
  return (e as Error)?.message || 'Request failed';
}

/** The page's status banner, reachable from any panel. */
export const GuildNotifyContext = createContext<GuildNotify>(() => undefined);

export function useGuildNotify(): GuildNotify {
  return useContext(GuildNotifyContext);
}

/**
 * Runs one guild request: tracks which action is busy, reports success / failure on the banner and
 * refreshes the hall snapshot, the shrine and the knight's run history afterwards.
 */
export function useGuildAction() {
  const queryClient = useQueryClient();
  const notify = useGuildNotify();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async <T,>(key: string, fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
      setBusy(key);
      try {
        const result = await fn();
        if (success) notify(success);
        return result;
      } catch (e) {
        notify(errorText(e), true);
        return undefined;
      } finally {
        setBusy(null);
        void queryClient.invalidateQueries({ queryKey: GUILD_STATE_KEY });
        void queryClient.invalidateQueries({ queryKey: GUILD_APPROVALS_KEY });
        void queryClient.invalidateQueries({ queryKey: ['guild-runs'] });
      }
    },
    [notify, queryClient],
  );
  return { busy, run };
}
