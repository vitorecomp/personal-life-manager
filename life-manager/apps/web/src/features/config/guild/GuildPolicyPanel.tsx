import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FUI_TOKENS } from '@hermes/ui';
import { apiGet, apiPut } from '../../../shared/api/http';

/**
 * Config › GUILD: the guild policy, i.e. what default knights (the shared MCP identity) may do with
 * the app's /mcp tools, per domain. Champions carry their own policy in the forge.
 */

export const GUILD_POLICY_DOMAINS = [
  { key: 'dashboards', label: 'Dashboards', note: 'Room monitor decks and widgets' },
  { key: 'todos', label: 'Todos', note: 'Tasks, projects and the focus timer' },
  { key: 'routines', label: 'Routines', note: 'Day profiles, habits and reviews' },
  { key: 'goals', label: 'Goals', note: 'Yearly goals and OKRs' },
  { key: 'courses', label: 'Courses', note: 'Courses, quizzes and spaced reviews' },
  { key: 'finance', label: 'Finance', note: 'Writes always ask, whatever the policy' },
  { key: 'servers', label: 'Servers', note: 'The infrastructure prober' },
] as const;

export type GuildPolicyMode = 'READ' | 'APPROVE' | 'AUTO';
export type GuildPolicyMap = Record<string, GuildPolicyMode>;

const MODES: ReadonlyArray<{ mode: GuildPolicyMode; label: string; hint: string }> = [
  { mode: 'READ', label: 'READ', hint: 'Reads only; writes are refused' },
  { mode: 'APPROVE', label: 'APPROVE', hint: 'Writes wait on the shrine' },
  { mode: 'AUTO', label: 'AUTO', hint: 'Writes run at once (undo available)' },
];

export const GUILD_POLICY_KEY = ['guild-policy'] as const;

function normalizePolicy(raw: unknown): GuildPolicyMap {
  const source = raw && typeof raw === 'object' && 'policy' in (raw as object) ? (raw as { policy: unknown }).policy : raw;
  const out: GuildPolicyMap = {};
  for (const d of GUILD_POLICY_DOMAINS) {
    const value = source && typeof source === 'object' ? String((source as Record<string, unknown>)[d.key] ?? '').toUpperCase() : '';
    out[d.key] = value === 'READ' || value === 'AUTO' ? value : 'APPROVE';
  }
  return out;
}

export async function getGuildPolicy(): Promise<GuildPolicyMap> {
  return normalizePolicy(await apiGet<unknown>('/api/guild/policy'));
}

export async function putGuildPolicy(policy: GuildPolicyMap): Promise<GuildPolicyMap> {
  return normalizePolicy(await apiPut<unknown>('/api/guild/policy', policy));
}

const mono = FUI_TOKENS.fontMono;

export interface GuildPolicyPanelProps {
  /** Switches Config to the GALLERY tab with this filter (the visitor looks link). */
  onOpenGallery?: (filter: { kind: 'visitor' | 'knight' }) => void;
}

export function GuildPolicyPanel({ onOpenGallery }: GuildPolicyPanelProps = {}): React.ReactElement {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: GUILD_POLICY_KEY, queryFn: getGuildPolicy });
  const [draft, setDraft] = useState<GuildPolicyMap | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    if (query.data && draft === null) setDraft(query.data);
  }, [query.data, draft]);

  const dirty = Boolean(draft && query.data && GUILD_POLICY_DOMAINS.some((d) => draft[d.key] !== query.data![d.key]));

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setStatus(null);
    try {
      const saved = await putGuildPolicy(draft);
      queryClient.setQueryData(GUILD_POLICY_KEY, saved);
      setDraft(saved);
      void queryClient.invalidateQueries({ queryKey: ['guild-state'] });
      setStatus({ text: 'Guild policy saved.', error: false });
    } catch (e) {
      const body = (e as { body?: { message?: unknown } }).body;
      const message = body && typeof body.message === 'string' ? body.message : (e as Error).message;
      setStatus({ text: `Could not save: ${message}`, error: true });
    } finally {
      setSaving(false);
    }
  };

  const cell: React.CSSProperties = { padding: '8px 10px', borderBottom: `1px solid ${FUI_TOKENS.borderHairline}`, fontFamily: mono, fontSize: '12px' };

  return (
    <div data-testid="guild-policy-panel" style={{ display: 'flex', flexDirection: 'column', gap: '14px', borderRadius: '0px' }}>
      <section style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ fontFamily: mono, fontSize: '12px', fontWeight: 700, color: FUI_TOKENS.accentOrange, letterSpacing: '0.06em' }}>GUILD POLICY // SHARED MCP IDENTITY</div>
        <p style={{ margin: 0, fontFamily: mono, fontSize: '12px', color: FUI_TOKENS.inkMuted }}>
          What default knights may do with the app's tools, per domain. Champions have their own policy in the forge.
        </p>
        {query.isLoading && <div style={{ fontFamily: mono, fontSize: '12px', color: FUI_TOKENS.inkMuted }}>Loading…</div>}
        {query.isError && (
          <div data-testid="guild-policy-error" style={{ fontFamily: mono, fontSize: '12px', color: FUI_TOKENS.accentVermilion }}>
            Could not load the guild policy: {(query.error as Error).message}
          </div>
        )}
        {draft && (
          <table style={{ width: '100%', borderCollapse: 'collapse', border: `1px solid ${FUI_TOKENS.borderHairline}` }}>
            <tbody>
              {GUILD_POLICY_DOMAINS.map((d) => (
                <tr key={d.key} data-testid={`guild-policy-row-${d.key}`}>
                  <td style={{ ...cell, color: FUI_TOKENS.inkStark, fontWeight: 700, width: '140px' }}>{d.label}</td>
                  <td style={{ ...cell, color: FUI_TOKENS.inkMuted }}>{d.note}</td>
                  <td style={{ ...cell, width: '280px' }}>
                    <span role="group" aria-label={`${d.label} policy`} style={{ display: 'inline-flex', border: `1px solid ${FUI_TOKENS.borderHairline}` }}>
                      {MODES.map((m) => {
                        const on = draft[d.key] === m.mode;
                        return (
                          <button
                            key={m.mode}
                            type="button"
                            title={m.hint}
                            aria-pressed={on}
                            data-testid={`guild-policy-${d.key}-${m.mode.toLowerCase()}`}
                            onClick={() => setDraft({ ...draft, [d.key]: m.mode })}
                            style={{
                              minHeight: '26px',
                              padding: '2px 10px',
                              fontFamily: mono,
                              fontSize: '12px',
                              fontWeight: 700,
                              color: on ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkMuted,
                              background: on ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
                              border: 'none',
                              borderRight: `1px solid ${FUI_TOKENS.borderHairline}`,
                              borderRadius: '0px',
                              cursor: 'pointer',
                            }}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <button
            type="button"
            data-testid="guild-policy-save"
            disabled={!dirty || saving}
            onClick={() => void save()}
            style={{
              padding: '6px 14px',
              fontFamily: mono,
              fontSize: '12px',
              fontWeight: 700,
              color: FUI_TOKENS.bgCarbon,
              background: FUI_TOKENS.accentOrange,
              border: `1px solid ${FUI_TOKENS.accentOrange}`,
              borderRadius: '0px',
              cursor: !dirty || saving ? 'not-allowed' : 'pointer',
              opacity: !dirty || saving ? 0.5 : 1,
            }}
          >
            {saving ? '[SAVING…]' : '[SAVE POLICY]'}
          </button>
          {dirty && (
            <button
              type="button"
              data-testid="guild-policy-reset"
              onClick={() => setDraft(query.data ?? null)}
              style={{ padding: '6px 12px', fontFamily: mono, fontSize: '12px', color: FUI_TOKENS.inkMuted, background: 'transparent', border: `1px solid ${FUI_TOKENS.borderHairline}`, borderRadius: '0px', cursor: 'pointer' }}
            >
              [RESET]
            </button>
          )}
          {status && (
            <span data-testid="guild-policy-status" role="status" style={{ fontFamily: mono, fontSize: '12px', color: status.error ? FUI_TOKENS.accentVermilion : FUI_TOKENS.accentPhosphor }}>
              {status.text}
            </span>
          )}
        </div>
      </section>

      <section
        data-testid="guild-visitor-looks"
        style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px', border: `1px dashed ${FUI_TOKENS.borderHairline}`, borderRadius: '0px' }}
      >
        <div style={{ fontFamily: mono, fontSize: '12px', fontWeight: 700, color: FUI_TOKENS.accentOrange, letterSpacing: '0.06em' }}>VISITOR LOOKS</div>
        <p style={{ margin: 0, fontFamily: mono, fontSize: '12px', color: FUI_TOKENS.inkMuted }}>
          Tavern visitors wear the approved visitor characters of the gallery, the built-in traveler, courier, scribe and
          pilgrim included; each session keeps the same one. Generate new ones there, or retire one to send it away.
        </p>
        <div>
          <button
            type="button"
            data-testid="guild-visitor-looks-gallery-link"
            onClick={() => onOpenGallery?.({ kind: 'visitor' })}
            style={{ padding: '6px 12px', fontFamily: mono, fontSize: '12px', fontWeight: 700, color: FUI_TOKENS.inkStark, background: FUI_TOKENS.bgCarbon, border: `1px solid ${FUI_TOKENS.borderHairline}`, borderRadius: '0px', cursor: 'pointer' }}
          >
            [OPEN VISITORS IN GALLERY →]
          </button>
        </div>
      </section>
    </div>
  );
}
