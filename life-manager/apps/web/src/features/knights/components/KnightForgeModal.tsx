import React, { useEffect, useState } from 'react';
import {
  normalizeGender,
  normalizeKnightArchetype,
  type AgentTrigger,
  type AgentTriggerType,
  type CreateAgentTriggerPayload,
  type GuildAgent,
  type KnightPayload,
} from '../api';
import type { GuildGender, GuildPolicy, KnightArchetype, KnightDraft, SkillPolicyMode } from '../guildTypes';
import {
  ARCHETYPE_DESCRIPTORS,
  CHAMPION_GOLD,
  CREST_PALETTE,
  DOMAIN_EVENT_TRIGGERS,
  GUILD_DOMAINS,
  SOUL_TEMPLATE_VARIABLES,
  defaultChampionPolicy,
  domainPolicyMode,
  insertSoulTemplateVariable,
  setDomainPolicy,
  slugifyAgentName,
  validHex,
  validateForgeInput,
  type CharacterLook,
  type DomainMode,
} from '../guildModel';
import { ForgeLookSection } from './ForgeLookSection';

export interface ForgeSubmitOptions {
  /** Create mode: commission the new knight as a champion right away (create, then promote). */
  champion: boolean;
  pendingTriggers: CreateAgentTriggerPayload[];
  /**
   * A look change made in the forge (`POST /api/agents/{id}/look`, after create for a new knight):
   * an asset id, `null` for the placeholder, `undefined` when unchanged.
   */
  lookAssetId?: string | null;
  /** Create mode: queue a look generation for the new knight once it exists. */
  generateLook?: boolean;
}

export interface KnightForgeModalProps {
  isOpen: boolean;
  mode: 'create' | 'edit';
  /** The full agent row (edit mode). */
  knight: GuildAgent | null;
  /** Prefill from a recruited visitor (create mode). */
  draft?: KnightDraft | null;
  triggers: readonly AgentTrigger[];
  guildPolicy: GuildPolicy;
  /** What the knight wears now (edit mode, from the hall snapshot): the LOOK preview's starting point. */
  currentLook?: CharacterLook | null;
  onClose: () => void;
  onSubmit: (payload: KnightPayload, options: ForgeSubmitOptions) => Promise<void>;
  onDelete?: (knightId: string) => Promise<void>;
  onAddTrigger?: (knightId: string, trigger: CreateAgentTriggerPayload) => Promise<void>;
  onDeleteTrigger?: (knightId: string, triggerId: string) => Promise<void>;
  onPromote?: (knightId: string) => Promise<void>;
  onDemote?: (knightId: string) => Promise<void>;
  isSubmitting?: boolean;
}

const MODES: readonly DomainMode[] = ['NONE', 'READ', 'APPROVE', 'AUTO'];
const DEFAULT_DAILY_TOKENS = 128000;

type Confirm = 'promote' | 'demote' | 'delete' | null;

function Segment<T extends string>({
  value,
  options,
  onChange,
  label,
  testId,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
  label: string;
  testId: (v: T) => string;
}): React.ReactElement {
  return (
    <span className="guild-segment" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} data-testid={testId(o.value)} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

/**
 * The forge: commission or edit a knight — identity, look (a gallery look or the placeholder), SOUL
 * instructions, budget, champion rank and its tools policy, triggers.
 */
export function KnightForgeModal(props: KnightForgeModalProps): React.ReactElement | null {
  const { isOpen, mode, knight, draft, triggers, guildPolicy, onClose, onSubmit, isSubmitting = false } = props;
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [archetype, setArchetype] = useState<KnightArchetype>('paladin');
  const [gender, setGender] = useState<GuildGender>('male');
  const [crest, setCrest] = useState<string>(CREST_PALETTE[0]);
  const [enabled, setEnabled] = useState(true);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<'low' | 'medium' | 'high'>('medium');
  const [soul, setSoul] = useState('');
  const [briefing, setBriefing] = useState('');
  const [budgetUsd, setBudgetUsd] = useState(5);
  const [dailyTokens, setDailyTokens] = useState(DEFAULT_DAILY_TOKENS);
  const [policy, setPolicy] = useState<Record<string, SkillPolicyMode>>(defaultChampionPolicy);
  const [championOnCreate, setChampionOnCreate] = useState(false);
  const [cron, setCron] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [newTriggerType, setNewTriggerType] = useState<AgentTriggerType>('cron');
  const [newTriggerValue, setNewTriggerValue] = useState('0 9 * * 1-5');
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [rankBusy, setRankBusy] = useState(false);
  const [lookAssetId, setLookAssetId] = useState<string | null>(null);
  const [initialLookId, setInitialLookId] = useState<string | null>(null);
  const [generateLook, setGenerateLook] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setErrors([]);
    setConfirm(null);
    const wearing = mode === 'edit' && knight ? (knight.sprite_asset_id ?? knight.portrait_asset_id ?? null) : null;
    setLookAssetId(wearing);
    setInitialLookId(wearing);
    setGenerateLook(false);
    if (mode === 'edit' && knight) {
      const cfg = (knight.model_config ?? {}) as Record<string, unknown>;
      setName(knight.name);
      setSlug(knight.slug);
      setSlugTouched(true);
      setArchetype(normalizeKnightArchetype(knight.knight_archetype));
      setGender(normalizeGender(knight.gender));
      setCrest(validHex(knight.crest_color, CREST_PALETTE[0]));
      setEnabled(knight.enabled !== false);
      setModel(typeof cfg.model === 'string' ? cfg.model : '');
      setEffort(cfg.thinking_effort === 'low' || cfg.thinking_effort === 'high' ? cfg.thinking_effort : 'medium');
      setSoul(knight.system_prompt ?? '');
      setBriefing(knight.briefing ?? '');
      setBudgetUsd(Math.max(0, Number(knight.monthly_budget_cents ?? 500)) / 100);
      setDailyTokens(Number(cfg.ep_daily_tokens ?? cfg.max_context_tokens ?? DEFAULT_DAILY_TOKENS) || DEFAULT_DAILY_TOKENS);
      const tp = knight.tools_policy;
      setPolicy(tp && typeof tp === 'object' && Object.keys(tp).length > 0 ? (tp as Record<string, SkillPolicyMode>) : defaultChampionPolicy());
      setChampionOnCreate(false);
    } else {
      const arch = normalizeKnightArchetype(draft?.knight_archetype ?? draft?.archetype ?? 'paladin');
      const desc = ARCHETYPE_DESCRIPTORS.find((a) => a.archetype === arch) ?? ARCHETYPE_DESCRIPTORS[0]!;
      setName(draft?.name ?? '');
      setSlug(draft?.slug ?? (draft?.name ? slugifyAgentName(draft.name) : ''));
      setSlugTouched(Boolean(draft?.slug));
      setArchetype(arch);
      setGender(normalizeGender(draft?.gender ?? 'male'));
      setCrest(validHex(draft?.crest_color, desc.defaultCrest));
      setEnabled(true);
      setModel(draft?.model ?? '');
      setEffort('medium');
      setSoul(draft?.system_prompt ?? draft?.instructions ?? desc.defaultOath);
      setBriefing(draft?.briefing ?? '');
      setBudgetUsd(5);
      setDailyTokens(DEFAULT_DAILY_TOKENS);
      setPolicy(defaultChampionPolicy());
      setChampionOnCreate(Boolean(draft?.is_champion));
      setCron('');
      setEvents([]);
    }
  }, [isOpen, mode, knight, draft]);

  if (!isOpen) return null;

  const isChampion = mode === 'edit' ? Boolean(knight?.is_champion) : championOnCreate;
  const crestOk = validHex(crest);

  const pickArchetype = (next: KnightArchetype) => {
    const prevDesc = ARCHETYPE_DESCRIPTORS.find((a) => a.archetype === archetype);
    const desc = ARCHETYPE_DESCRIPTORS.find((a) => a.archetype === next)!;
    setArchetype(next);
    if (mode === 'create' && (!soul.trim() || soul === prevDesc?.defaultOath)) setSoul(desc.defaultOath);
    if (mode === 'create' && prevDesc && crest === prevDesc.defaultCrest) setCrest(desc.defaultCrest);
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isSubmitting) return;
    const problems = validateForgeInput({ name, systemPrompt: soul, crestColor: crest, monthlyBudgetUsd: budgetUsd, dailyTokens, cron });
    if (problems.length > 0) {
      setErrors(problems);
      return;
    }
    setErrors([]);
    const baseCfg = mode === 'edit' && knight?.model_config && typeof knight.model_config === 'object' ? (knight.model_config as Record<string, unknown>) : {};
    const modelConfig: Record<string, unknown> = {
      ...baseCfg,
      thinking_effort: effort,
      max_context_tokens: Math.round(dailyTokens),
      ep_daily_tokens: Math.round(dailyTokens),
    };
    if (model.trim()) modelConfig.model = model.trim();
    else delete modelConfig.model;
    const payload: KnightPayload = {
      ...(mode === 'create' ? { slug: slug.trim() || slugifyAgentName(name) } : {}),
      name: name.trim(),
      knight_archetype: archetype,
      gender,
      crest_color: crest.trim(),
      system_prompt: soul.trim(),
      model_config: modelConfig,
      monthly_budget_cents: Math.round(budgetUsd * 100),
      enabled,
      ...(isChampion ? { briefing: briefing.trim(), tools_policy: policy } : {}),
    };
    const pendingTriggers: CreateAgentTriggerPayload[] = [];
    if (mode === 'create') {
      if (cron.trim()) pendingTriggers.push({ type: 'cron', config_json: { cron: cron.trim(), description: `Schedule ${cron.trim()}` } });
      for (const ev of events) pendingTriggers.push({ type: 'event', config_json: { event: ev, description: `On ${ev}` } });
    }
    await onSubmit(payload, {
      champion: mode === 'create' && championOnCreate,
      pendingTriggers,
      lookAssetId: lookAssetId !== initialLookId ? lookAssetId : undefined,
      generateLook: mode === 'create' && generateLook,
    });
  };

  const rankAction = async (kind: 'promote' | 'demote') => {
    if (!knight) return;
    setRankBusy(true);
    try {
      await (kind === 'promote' ? props.onPromote?.(knight.id) : props.onDemote?.(knight.id));
    } finally {
      setRankBusy(false);
      setConfirm(null);
    }
  };

  const addTrigger = async () => {
    if (!knight || !props.onAddTrigger) return;
    const value = newTriggerValue.trim();
    if (!value) return;
    const body: CreateAgentTriggerPayload =
      newTriggerType === 'cron'
        ? { type: 'cron', config_json: { cron: value, description: `Schedule ${value}` } }
        : newTriggerType === 'event'
          ? { type: 'event', config_json: { event: value, description: `On ${value}` } }
          : { type: newTriggerType, config_json: { webhook_secret: value, description: 'Webhook' } };
    await props.onAddTrigger(knight.id, body);
  };

  const policyLabel = (mode: string) => (mode === 'NONE' ? 'NO ACCESS' : mode);

  return (
    <div className="guild-modal" role="dialog" aria-modal="true" aria-label="Knight Forge" data-testid="knight-forge-modal">
      <form className="guild-modal__box" onSubmit={submit} style={isChampion ? { borderColor: CHAMPION_GOLD } : undefined}>
        <div className="guild-modal__head">
          <div>
            <span className="guild-header__code">THE FORGE // {mode === 'create' ? 'COMMISSION A KNIGHT' : `REFORGING ${knight?.name?.toUpperCase() ?? ''}`}</span>
            <h2>
              {isChampion && <span style={{ color: CHAMPION_GOLD }}>◆ </span>}
              {name.trim() || (mode === 'create' ? 'New knight' : knight?.name)}
            </h2>
          </div>
          <button type="button" className="guild-btn" data-testid="forge-cancel-btn" onClick={onClose}>
            [✕ CANCEL]
          </button>
        </div>

        {errors.length > 0 && (
          <div className="guild-banner guild-banner--error" data-testid="forge-validation-error">
            {errors.join(' ')}
          </div>
        )}

        <div className="guild-grid-2">
          <fieldset className="guild-fieldset">
            <legend>IDENTITY</legend>
            <div className="guild-grid-2">
              <label className="guild-label" htmlFor="forge-name-input">
                NAME
                <input
                  id="forge-name-input"
                  className="guild-input"
                  data-testid="forge-name-input"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (!slugTouched) setSlug(slugifyAgentName(e.target.value));
                  }}
                  placeholder="e.g. Sir Chronos"
                />
              </label>
              <label className="guild-label" htmlFor="forge-slug-input">
                SLUG
                <input
                  id="forge-slug-input"
                  className="guild-input"
                  data-testid="forge-slug-input"
                  value={slug}
                  disabled={mode === 'edit'}
                  onChange={(e) => {
                    setSlug(e.target.value);
                    setSlugTouched(true);
                  }}
                />
              </label>
            </div>
            <label className="guild-label" htmlFor="forge-archetype-select">
              ARCHETYPE
              <select id="forge-archetype-select" className="guild-select" data-testid="forge-archetype-select" value={archetype} onChange={(e) => pickArchetype(normalizeKnightArchetype(e.target.value))}>
                {ARCHETYPE_DESCRIPTORS.map((a) => (
                  <option key={a.archetype} value={a.archetype}>
                    {a.label} — {a.roleTitle}
                  </option>
                ))}
              </select>
            </label>
            <div className="guild-row" style={{ justifyContent: 'space-between' }}>
              <span className="guild-label" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                GENDER
                <Segment<GuildGender>
                  label="Gender"
                  value={gender}
                  options={[
                    { value: 'male', label: 'MALE' },
                    { value: 'female', label: 'FEMALE' },
                  ]}
                  onChange={setGender}
                  testId={(v) => `forge-gender-${v}`}
                />
              </span>
              <label className="guild-label" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" data-testid="forge-enabled-toggle" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                ON DUTY
              </label>
            </div>
            <div className="guild-label">
              CREST
              <div className="guild-row">
                {CREST_PALETTE.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="guild-swatch"
                    style={{ background: c }}
                    aria-label={`Crest ${c}`}
                    aria-pressed={crest.toLowerCase() === c.toLowerCase()}
                    data-testid={`forge-swatch-${c.replace('#', '')}`}
                    onClick={() => setCrest(c)}
                  />
                ))}
                <input className="guild-input" style={{ width: 96 }} aria-label="Crest hex" data-testid="forge-crest-input" value={crest} onChange={(e) => setCrest(e.target.value)} />
              </div>
            </div>
          </fieldset>

          <ForgeLookSection
            mode={mode}
            knightId={mode === 'edit' ? (knight?.id ?? null) : null}
            name={name}
            archetype={archetype}
            gender={gender}
            crest={crestOk}
            lookAssetId={lookAssetId}
            currentLook={mode === 'edit' ? (props.currentLook ?? null) : null}
            onPickLook={setLookAssetId}
            generateAfterForge={generateLook}
            onGenerateAfterForge={setGenerateLook}
          />
        </div>

        <fieldset className="guild-fieldset">
          <legend>SOUL</legend>
          <div className="guild-grid-3">
            <label className="guild-label" style={{ gridColumn: 'span 2' }} htmlFor="forge-model-input">
              MODEL (blank = the gateway profile's default)
              <input id="forge-model-input" className="guild-input" data-testid="forge-model-input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="gateway default" />
            </label>
            <label className="guild-label" htmlFor="forge-effort-select">
              EFFORT
              <select id="forge-effort-select" className="guild-select" data-testid="forge-effort-select" value={effort} onChange={(e) => setEffort(e.target.value as 'low' | 'medium' | 'high')}>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </label>
          </div>
          <label className="guild-label" htmlFor="forge-soul-textarea">
            INSTRUCTIONS (SOUL)
            <textarea id="forge-soul-textarea" className="guild-textarea" data-testid="forge-soul-textarea" rows={5} value={soul} onChange={(e) => setSoul(e.target.value)} />
          </label>
          <div className="guild-row">
            {SOUL_TEMPLATE_VARIABLES.map((v) => (
              <button
                key={v.token}
                type="button"
                className="guild-btn guild-btn--small"
                title={v.description}
                data-testid={`soul-var-${v.token.replace(/[{}]/g, '')}`}
                onClick={() => setSoul((cur) => insertSoulTemplateVariable(cur, v.token))}
              >
                {v.token}
              </button>
            ))}
          </div>
          {isChampion && (
            <label className="guild-label" htmlFor="forge-briefing-textarea">
              BRIEFING (champions: standing orders appended to SOUL.md)
              <textarea
                id="forge-briefing-textarea"
                className="guild-textarea"
                data-testid="forge-briefing-textarea"
                rows={3}
                value={briefing}
                onChange={(e) => setBriefing(e.target.value)}
                placeholder="e.g. You own the finance reviews. Report every Friday."
              />
            </label>
          )}
        </fieldset>

        <div className="guild-grid-2">
          <fieldset className="guild-fieldset">
            <legend>BUDGET</legend>
            <label className="guild-label" htmlFor="forge-budget-input">
              MONTHLY BUDGET (USD)
              <input id="forge-budget-input" className="guild-input" type="number" min={0} step={0.5} data-testid="forge-budget-input" value={budgetUsd} onChange={(e) => setBudgetUsd(Number(e.target.value))} />
            </label>
            <label className="guild-label" htmlFor="forge-ep-max-input">
              DAILY TOKENS
              <input id="forge-ep-max-input" className="guild-input" type="number" min={1000} step={1000} data-testid="forge-ep-max-input" value={dailyTokens} onChange={(e) => setDailyTokens(Number(e.target.value))} />
            </label>
          </fieldset>

          <fieldset className="guild-fieldset" data-testid="forge-rank-section" style={isChampion ? { borderColor: CHAMPION_GOLD } : undefined}>
            <legend>RANK</legend>
            {mode === 'create' ? (
              <label className="guild-label" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, color: '#E4E6EB' }}>
                <input type="checkbox" data-testid="forge-champion-toggle" checked={championOnCreate} onChange={(e) => setChampionOnCreate(e.target.checked)} />
                <span>
                  <strong style={{ color: CHAMPION_GOLD }}>◆ Commission as champion</strong>
                  <br />
                  <span className="guild-note">Its own Hermes profile, MCP identity, tools policy and briefing. Default knights share the main profile and the guild policy.</span>
                </span>
              </label>
            ) : isChampion ? (
              <>
                <span className="guild-note" style={{ color: CHAMPION_GOLD }}>
                  ◆ CHAMPION — profile {knight?.hermes_profile ?? `knight-${knight?.slug}`}
                </span>
                <button type="button" className="guild-btn guild-btn--danger" data-testid="forge-demote-btn" onClick={() => setConfirm('demote')}>
                  [DEMOTE]
                </button>
              </>
            ) : (
              <>
                <span className="guild-note">Default knight — shares the main profile and the guild policy.</span>
                <button type="button" className="guild-btn guild-btn--gold" data-testid="forge-promote-btn" onClick={() => setConfirm('promote')}>
                  [◆ PROMOTE TO CHAMPION]
                </button>
              </>
            )}
            {(confirm === 'promote' || confirm === 'demote') && knight && (
              <div className="guild-confirm" data-testid={`forge-${confirm}-confirm`}>
                {confirm === 'promote'
                  ? `Promote ${knight.name}? The guild writes the Hermes profile knight-${knight.slug} with its own MCP identity; its next quests run there under its own tools policy.`
                  : `Demote ${knight.name}? Its profile folder is archived (never deleted) and it goes back to the guild policy.`}
                <div className="guild-row">
                  <button
                    type="button"
                    className={`guild-btn ${confirm === 'promote' ? 'guild-btn--gold' : 'guild-btn--danger'}`}
                    data-testid={`forge-${confirm}-confirm-btn`}
                    disabled={rankBusy}
                    onClick={() => void rankAction(confirm)}
                  >
                    {confirm === 'promote' ? '[CONFIRM PROMOTION]' : '[CONFIRM DEMOTION]'}
                  </button>
                  <button type="button" className="guild-btn" onClick={() => setConfirm(null)}>
                    [BACK]
                  </button>
                </div>
              </div>
            )}
          </fieldset>
        </div>

        <fieldset className="guild-fieldset" data-testid="forge-policy-section">
          <legend>TOOLS POLICY</legend>
          {isChampion ? (
            <>
              <span className="guild-note">Per domain of the app's /mcp tools, for this champion's own identity. Finance writes always ask.</span>
              {GUILD_DOMAINS.map((d) => (
                <div key={d} className="guild-row" style={{ justifyContent: 'space-between' }}>
                  <span className="guild-mono" style={{ fontSize: 12 }}>
                    {d}.*
                  </span>
                  <Segment<DomainMode>
                    label={`${d} policy`}
                    value={domainPolicyMode(policy, d)}
                    options={MODES.map((m) => ({ value: m, label: policyLabel(m) }))}
                    onChange={(m) => setPolicy(setDomainPolicy(policy, d, m))}
                    testId={(m) => `forge-policy-${d}-${m.toLowerCase()}`}
                  />
                </div>
              ))}
            </>
          ) : (
            <span className="guild-note" data-testid="forge-policy-guild-note">
              Uses the guild policy (Config › GUILD):{' '}
              {GUILD_DOMAINS.map((d) => `${d} ${String(guildPolicy[d] ?? 'APPROVE')}`).join(' · ')}
            </span>
          )}
        </fieldset>

        <fieldset className="guild-fieldset">
          <legend>TRIGGERS</legend>
          {mode === 'create' ? (
            <>
              <label className="guild-label" htmlFor="forge-cron-input">
                SCHEDULE (cron, optional)
                <input id="forge-cron-input" className="guild-input" data-testid="forge-cron-input" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 8 * * *" />
              </label>
              <div className="guild-row">
                {DOMAIN_EVENT_TRIGGERS.map((t) => {
                  const on = events.includes(t.event);
                  return (
                    <button
                      key={t.event}
                      type="button"
                      className="guild-pick"
                      aria-pressed={on}
                      title={t.description}
                      data-testid={`forge-event-toggle-${t.event}`}
                      onClick={() => setEvents((cur) => (on ? cur.filter((x) => x !== t.event) : [...cur, t.event]))}
                    >
                      {on ? '☑' : '☐'} {t.event}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              {triggers.length === 0 && <div className="guild-empty">No triggers: quests come from you, the council or recruits.</div>}
              <ul className="guild-list">
                {triggers.map((t) => {
                  const cfg = (t.config_json ?? {}) as Record<string, unknown>;
                  return (
                    <li key={t.id} className="guild-item" data-testid={`forge-trigger-row-${t.id}`}>
                      <span className="guild-item__main">
                        <span className="guild-item__title">
                          {String(t.type).toUpperCase()} · {String(cfg.cron ?? cfg.event ?? cfg.description ?? '')}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="guild-btn guild-btn--icon guild-btn--danger"
                        aria-label="Delete trigger"
                        data-testid={`forge-delete-trigger-${t.id}`}
                        onClick={() => knight && props.onDeleteTrigger?.(knight.id, t.id)}
                      >
                        ✕
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="guild-row" style={{ flexWrap: 'nowrap' }}>
                <select
                  className="guild-select"
                  style={{ width: 120 }}
                  aria-label="Trigger type"
                  data-testid="forge-new-trigger-type"
                  value={newTriggerType}
                  onChange={(e) => {
                    const t = e.target.value as AgentTriggerType;
                    setNewTriggerType(t);
                    setNewTriggerValue(t === 'cron' ? '0 9 * * 1-5' : t === 'event' ? DOMAIN_EVENT_TRIGGERS[0].event : '');
                  }}
                >
                  <option value="cron">cron</option>
                  <option value="event">event</option>
                  <option value="webhook">webhook</option>
                </select>
                {newTriggerType === 'event' ? (
                  <select className="guild-select" aria-label="Event" data-testid="forge-new-trigger-value" value={newTriggerValue} onChange={(e) => setNewTriggerValue(e.target.value)}>
                    {DOMAIN_EVENT_TRIGGERS.map((t) => (
                      <option key={t.event} value={t.event}>
                        {t.event}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="guild-input"
                    aria-label={newTriggerType === 'cron' ? 'Cron expression' : 'Webhook secret'}
                    data-testid="forge-new-trigger-value"
                    value={newTriggerValue}
                    onChange={(e) => setNewTriggerValue(e.target.value)}
                    placeholder={newTriggerType === 'cron' ? '0 9 * * 1-5' : 'shared secret (X-Webhook-Secret)'}
                  />
                )}
                <button type="button" className="guild-btn" data-testid="forge-add-trigger-btn" disabled={!newTriggerValue.trim()} onClick={() => void addTrigger()}>
                  [+ ADD]
                </button>
              </div>
            </>
          )}
        </fieldset>

        {confirm === 'delete' && knight && (
          <div className="guild-confirm" data-testid="forge-delete-confirm">
            Dismiss {knight.name} from the guild? Its runs stay in the history{knight.is_champion ? '; its profile is archived' : ''}.
            <div className="guild-row">
              <button type="button" className="guild-btn guild-btn--danger" data-testid="forge-delete-confirm-btn" onClick={() => void props.onDelete?.(knight.id)}>
                [DISMISS KNIGHT]
              </button>
              <button type="button" className="guild-btn" onClick={() => setConfirm(null)}>
                [BACK]
              </button>
            </div>
          </div>
        )}

        <div className="guild-row" style={{ justifyContent: 'space-between' }}>
          <span>
            {mode === 'edit' && knight && props.onDelete && (
              <button type="button" className="guild-btn guild-btn--danger" data-testid="forge-delete-btn" onClick={() => setConfirm('delete')}>
                [DISMISS]
              </button>
            )}
          </span>
          <button type="submit" className={`guild-btn ${isChampion ? 'guild-btn--gold' : 'guild-btn--primary'}`} data-testid="forge-submit-btn" disabled={isSubmitting}>
            {isSubmitting ? '[FORGING…]' : mode === 'create' ? '[⚒ FORGE KNIGHT]' : '[⚒ SAVE]'}
          </button>
        </div>
      </form>
    </div>
  );
}
