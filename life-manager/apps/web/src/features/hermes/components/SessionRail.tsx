import React, { useMemo, useState } from 'react';
import { FuiFigureRow, FUI_TOKENS } from '@hermes/ui';
import type { GatewaySessionView, HermesSessionDto } from '../api';
import {
  gatewayActivityIso,
  groupGatewaySessions,
  MASKED_TITLE,
  sourceMeta,
  type SourceTone,
} from '../gatewayModel';
import { formatActivityTime, originLabel, sessionActivityIso } from '../hermesModel';
import type { HermesSelection } from '../sessionUrl';

export interface SessionRailProps {
  sessions: GatewaySessionView[];
  legacySessions: HermesSessionDto[];
  selection: HermesSelection | null;
  masked: boolean;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  sources: string[];
  sourceFilter: string | null;
  onSourceFilterChange: (source: string | null) => void;
  activeOnly: boolean;
  activeWindowMinutes: number;
  onToggleActiveOnly: () => void;
  showArchived: boolean;
  onToggleShowArchived: () => void;
  legacyOpen: boolean;
  onToggleLegacyOpen: () => void;
  loading: boolean;
  listError: string | null;
  railError: string | null;
  creating: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onSelectSession: (sessionId: string) => void;
  onSelectLegacy: (sessionKey: string) => void;
  onCreateNewSession: () => void;
  onRenameSession: (sessionId: string, title: string) => void | Promise<void>;
  onSetFolder: (sessionId: string, folder: string) => void | Promise<void>;
  onTogglePinSession: (session: GatewaySessionView) => void | Promise<void>;
  onToggleArchiveSession: (session: GatewaySessionView) => void | Promise<void>;
  onForkSession: (sessionId: string) => void | Promise<void>;
  onDeleteSession: (sessionId: string) => void | Promise<void>;
}

export const SOURCE_TONE_COLOR: Readonly<Record<SourceTone, string>> = {
  amber: FUI_TOKENS.accentAmber,
  cyan: FUI_TOKENS.accentCyan,
  phosphor: FUI_TOKENS.accentPhosphor,
  orange: FUI_TOKENS.accentOrange,
  cream: FUI_TOKENS.accentCream,
  muted: FUI_TOKENS.inkMuted,
};

/** Source badge (`WEB/API`, `TELEGRAM`, `CLI`, ...) in its tone. */
export function SourceBadge({
  source,
  testId,
}: {
  source: string | null | undefined;
  testId?: string;
}): React.ReactElement {
  const meta = sourceMeta(source);
  const color = SOURCE_TONE_COLOR[meta.tone];
  return (
    <span
      data-testid={testId}
      data-source={source ?? ''}
      className="inline-block border px-1.5 py-0.5 font-mono text-xs font-semibold"
      style={{ borderColor: color, color, borderRadius: '0px' }}
    >
      {meta.label}
    </span>
  );
}

type InlineEdit = { id: string; field: 'title' | 'folder' } | null;

const actionBtn =
  'border border-fui-hairline bg-fui-panel px-1.5 py-0.5 font-mono text-xs text-fui-muted';

export function SessionRail({
  sessions,
  legacySessions,
  selection,
  masked,
  searchQuery,
  onSearchQueryChange,
  sources,
  sourceFilter,
  onSourceFilterChange,
  activeOnly,
  activeWindowMinutes,
  onToggleActiveOnly,
  showArchived,
  onToggleShowArchived,
  legacyOpen,
  onToggleLegacyOpen,
  loading,
  listError,
  railError,
  creating,
  hasMore,
  loadingMore,
  onLoadMore,
  onSelectSession,
  onSelectLegacy,
  onCreateNewSession,
  onRenameSession,
  onSetFolder,
  onTogglePinSession,
  onToggleArchiveSession,
  onForkSession,
  onDeleteSession,
}: SessionRailProps): React.ReactElement {
  const [editing, setEditing] = useState<InlineEdit>(null);
  const [editDraft, setEditDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const now = new Date();
  const grouped = useMemo(
    () => groupGatewaySessions(sessions, new Date()).filter((g) => g.count > 0),
    [sessions],
  );
  const legacyExpanded = legacyOpen || selection?.kind === 'legacy';

  const startEdit = (s: GatewaySessionView, field: 'title' | 'folder') => {
    setEditing({ id: s.id, field });
    setEditDraft(field === 'title' ? (masked ? '' : s.title || '') : s.folder || '');
  };

  const commitEdit = async () => {
    if (!editing) return;
    const { id, field } = editing;
    const value = editDraft.trim();
    setEditing(null);
    if (field === 'title') {
      if (value) await onRenameSession(id, value);
    } else {
      await onSetFolder(id, value);
    }
  };

  let figCounter = 0;

  const renderSessionRow = (s: GatewaySessionView) => {
    figCounter += 1;
    const isActive = selection?.kind === 'gateway' && selection.id === s.id;
    const meta = sourceMeta(s.source);
    const toneColor = SOURCE_TONE_COLOR[meta.tone];
    const title = masked ? MASKED_TITLE : s.title?.trim() || 'Untitled session';
    const preview = s.preview?.trim() ? (masked ? '••••••' : s.preview.trim()) : '';
    const msgCount = typeof s.message_count === 'number' ? s.message_count : 0;
    const isEditing = editing?.id === s.id;
    const confirmingDelete = confirmDeleteId === s.id;

    return (
      <div
        key={s.id}
        data-testid={`hermes-session-item-${s.id}`}
        data-session-id={s.id}
        data-source={s.source ?? ''}
        className="space-y-0"
      >
        {isEditing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void commitEdit();
            }}
            className="flex items-center gap-1 border border-fui-cyan bg-fui-carbon p-1.5"
          >
            <input
              type="text"
              data-testid={`hermes-${editing.field === 'title' ? 'rename' : 'folder'}-input-${s.id}`}
              aria-label={editing.field === 'title' ? 'Session title' : 'Session folder'}
              placeholder={editing.field === 'title' ? 'Session title' : 'Folder (empty clears)'}
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              autoFocus
              className="min-w-0 flex-1 border border-fui-hairline bg-fui-panel px-2 py-1 font-mono text-xs text-fui-stark focus:outline-none"
            />
            <button
              type="submit"
              data-testid={`hermes-${editing.field === 'title' ? 'rename' : 'folder'}-save-${s.id}`}
              className="border border-fui-phosphor px-2 py-1 font-mono text-xs text-fui-phosphor"
            >
              SAVE
            </button>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="border border-fui-hairline px-2 py-1 font-mono text-xs text-fui-muted"
            >
              ESC
            </button>
          </form>
        ) : (
          <FuiFigureRow
            code={`[FIG 4.${figCounter}]`}
            title={title}
            subtitle={`${meta.label} · ${msgCount} MSG · ${formatActivityTime(gatewayActivityIso(s), now)}`}
            active={isActive}
            tabColor={toneColor}
            statusDotColor={s.ended_at ? FUI_TOKENS.inkMuted : toneColor}
            phosphorSplitPct={isActive ? 68 : s.pinned ? 50 : 24}
            onSelect={() => onSelectSession(s.id)}
            aria-label={masked ? `Session ${figCounter}` : `Session ${title}`}
          />
        )}

        <div className="space-y-1 border border-t-0 border-fui-hairline bg-fui-carbon px-2 py-1 font-mono text-xs">
          {preview && (
            <div
              data-testid={`hermes-session-preview-${s.id}`}
              className="truncate text-fui-muted/75"
            >
              {preview}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap items-center gap-1">
              <SourceBadge source={s.source} testId={`hermes-session-source-${s.id}`} />
              {s.owner_agent_slug && (
                <span className="border border-fui-hairline px-1.5 py-0.5 text-fui-muted">
                  KNIGHT // {s.owner_agent_slug}
                </span>
              )}
              {s.ended_at && (
                <span className="border border-fui-hairline px-1.5 py-0.5 text-fui-muted/75 uppercase">
                  ENDED{s.end_reason ? ` · ${s.end_reason}` : ''}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid={`hermes-session-pin-${s.id}`}
                onClick={() => void onTogglePinSession(s)}
                className={`${actionBtn} hover:border-fui-orange hover:text-fui-orange`}
              >
                {s.pinned ? 'UNPIN' : 'PIN'}
              </button>
              <button
                type="button"
                data-testid={`hermes-session-rename-${s.id}`}
                onClick={() => startEdit(s, 'title')}
                className={`${actionBtn} hover:border-fui-cyan hover:text-fui-cyan`}
              >
                RENAME
              </button>
              <button
                type="button"
                data-testid={`hermes-session-folder-${s.id}`}
                onClick={() => startEdit(s, 'folder')}
                className={`${actionBtn} hover:border-fui-cyan hover:text-fui-cyan`}
              >
                FOLDER
              </button>
              <button
                type="button"
                data-testid={`hermes-session-fork-${s.id}`}
                title="Branch this transcript into a new session"
                onClick={() => void onForkSession(s.id)}
                className={`${actionBtn} text-fui-cyan hover:border-fui-cyan`}
              >
                ⑂ FORK
              </button>
              <button
                type="button"
                data-testid={`hermes-session-archive-${s.id}`}
                onClick={() => void onToggleArchiveSession(s)}
                className={`${actionBtn} hover:border-fui-cyan`}
              >
                {s.archived ? 'UNARCHIVE' : 'ARCHIVE'}
              </button>
              <button
                type="button"
                data-testid={`hermes-session-delete-${s.id}`}
                title="Deletes the transcript in the gateway, for every source"
                onClick={() => {
                  if (confirmingDelete) {
                    setConfirmDeleteId(null);
                    void onDeleteSession(s.id);
                  } else {
                    setConfirmDeleteId(s.id);
                  }
                }}
                className={`border px-1.5 py-0.5 font-mono text-xs text-fui-vermilion ${
                  confirmingDelete ? 'border-fui-vermilion bg-fui-arena font-semibold' : 'border-fui-hairline bg-fui-panel hover:border-fui-vermilion'
                }`}
              >
                {confirmingDelete ? 'CONFIRM DEL' : 'DEL'}
              </button>
              {confirmingDelete && (
                <button
                  type="button"
                  data-testid={`hermes-session-delete-cancel-${s.id}`}
                  onClick={() => setConfirmDeleteId(null)}
                  className={actionBtn}
                >
                  KEEP
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderLegacyRow = (s: HermesSessionDto) => {
    const isActive = selection?.kind === 'legacy' && selection.id === s.session_key;
    const msgCount =
      typeof s.message_count === 'number'
        ? s.message_count
        : Array.isArray(s.messages_json)
          ? s.messages_json.length
          : 0;
    const title = masked ? MASKED_TITLE : s.title?.trim() || s.session_key;
    return (
      <div
        key={s.session_key}
        data-testid={`hermes-legacy-item-${s.session_key}`}
        data-session-key={s.session_key}
      >
        <FuiFigureRow
          code="[LEG]"
          title={title}
          subtitle={`LEGACY · ${originLabel(s.origin)} · ${msgCount} MSG · ${formatActivityTime(sessionActivityIso(s), now)}`}
          active={isActive}
          tabColor={FUI_TOKENS.inkMuted}
          statusDotColor={FUI_TOKENS.inkMuted}
          phosphorSplitPct={isActive ? 68 : 12}
          onSelect={() => onSelectLegacy(s.session_key)}
          aria-label={masked ? 'Legacy session' : `Legacy session ${title}`}
        />
      </div>
    );
  };

  const activeReadout =
    selection?.kind === 'gateway'
      ? `SESSION: ${selection.id}`
      : selection?.kind === 'legacy'
        ? `LEGACY: ${selection.id}`
        : 'NEW CHAT (created on send)';

  return (
    <aside
      aria-label="Hermes Sessions"
      data-testid="hermes-session-rail"
      className="flex flex-col gap-2.5 border border-fui-hairline bg-fui-panel p-3 min-h-0 overflow-y-auto"
    >
      <div className="flex items-center justify-between gap-2 border-b border-fui-hairline pb-2">
        <div className="font-mono text-xs font-semibold uppercase tracking-wider text-fui-muted">
          SESSIONS // GATEWAY [04]
        </div>
        <button
          type="button"
          data-testid="hermes-new-session"
          title="New gateway session (Cmd+Shift+O)"
          disabled={creating}
          onClick={onCreateNewSession}
          className="border border-fui-orange bg-fui-arena px-2 py-1 font-mono text-xs font-semibold text-fui-orange hover:bg-fui-orange hover:text-fui-carbon disabled:opacity-50"
        >
          {creating ? 'CREATING…' : '+ NEW_CHAT'}
        </button>
      </div>

      <input
        type="search"
        data-testid="hermes-session-search"
        aria-label="Search Hermes sessions"
        value={searchQuery}
        onChange={(e) => onSearchQueryChange(e.target.value)}
        placeholder="Search sessions (title, preview, id)..."
        className="w-full border border-fui-hairline bg-fui-carbon px-2.5 py-1.5 font-mono text-xs text-fui-stark placeholder:text-fui-muted/75 focus:border-fui-cyan focus:outline-none"
      />

      {/* Source filter (gateway `?source=`) */}
      <div
        data-testid="hermes-source-filter"
        role="group"
        aria-label="Filter sessions by source"
        className="flex flex-wrap items-center gap-1 font-mono text-xs"
      >
        <span className="mr-1 uppercase text-fui-muted">SOURCE:</span>
        <button
          type="button"
          data-testid="hermes-source-filter-all"
          aria-pressed={sourceFilter === null}
          onClick={() => onSourceFilterChange(null)}
          className={`border px-1.5 py-0.5 font-mono text-xs ${
            sourceFilter === null
              ? 'border-fui-stark bg-fui-arena font-semibold text-fui-stark'
              : 'border-fui-hairline text-fui-muted'
          }`}
        >
          ALL
        </button>
        {sources.map((source) => {
          const meta = sourceMeta(source);
          const active = sourceFilter === source;
          const color = SOURCE_TONE_COLOR[meta.tone];
          return (
            <button
              key={source}
              type="button"
              data-testid={`hermes-source-filter-${source}`}
              aria-pressed={active}
              onClick={() => onSourceFilterChange(active ? null : source)}
              className="border px-1.5 py-0.5 font-mono text-xs"
              style={{
                borderColor: active ? color : FUI_TOKENS.borderHairline,
                color: active ? FUI_TOKENS.bgCarbon : color,
                backgroundColor: active ? color : 'transparent',
                fontWeight: active ? 700 : 500,
                borderRadius: '0px',
              }}
            >
              {meta.label}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-y border-fui-hairline py-1.5 font-mono text-xs">
        <span
          data-testid="hermes-active-session-key"
          className="min-w-0 truncate text-fui-cyan"
          title={activeReadout}
        >
          {activeReadout}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="hermes-active-filter"
            aria-pressed={activeOnly}
            title={`Only sessions active in the last ${activeWindowMinutes} minutes`}
            onClick={onToggleActiveOnly}
            className={`border px-1.5 py-0.5 font-mono text-xs ${
              activeOnly ? 'border-fui-phosphor text-fui-phosphor' : 'border-fui-hairline text-fui-muted'
            }`}
          >
            [ACTIVE {activeWindowMinutes >= 60 ? `${Math.round(activeWindowMinutes / 60)}H` : `${activeWindowMinutes}M`}]
          </button>
          <button
            type="button"
            data-testid="hermes-show-archived-toggle"
            aria-pressed={showArchived}
            onClick={onToggleShowArchived}
            className={`border px-1.5 py-0.5 font-mono text-xs ${
              showArchived ? 'border-fui-cyan text-fui-cyan' : 'border-fui-hairline text-fui-muted'
            }`}
          >
            {showArchived ? '[HIDE ARCHIVED]' : '[ARCHIVED]'}
          </button>
        </div>
      </div>

      {railError && (
        <div
          data-testid="hermes-rail-error"
          role="alert"
          className="border border-fui-vermilion bg-fui-carbon px-2 py-1.5 font-mono text-xs text-fui-vermilion"
        >
          {railError}
        </div>
      )}
      {listError && (
        <div
          data-testid="hermes-gateway-offline"
          role="status"
          className="border border-fui-orange bg-fui-carbon px-2 py-1.5 font-mono text-xs text-fui-orange"
        >
          GATEWAY // {listError}
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto pr-0.5">
        {grouped.length === 0 ? (
          <div
            data-testid="hermes-session-empty"
            className="border border-fui-hairline bg-fui-carbon p-3 font-mono text-xs text-fui-muted"
          >
            {loading ? (
              'Loading gateway sessions…'
            ) : (
              <>
                No gateway sessions for this filter. Press{' '}
                <span className="text-fui-orange">+ NEW_CHAT</span> or{' '}
                <span className="text-fui-cyan">Cmd+Shift+O</span>, or just type below.
              </>
            )}
          </div>
        ) : (
          grouped.map((group) => (
            <div key={group.id} data-testid={`hermes-session-group-${group.id}`} className="space-y-1.5">
              <div className="flex items-center justify-between font-mono text-xs uppercase tracking-wider text-fui-muted">
                <span>{group.label}</span>
                <span className="text-fui-muted/75">[{group.count}]</span>
              </div>
              {group.sessions.length > 0 && (
                <div className="space-y-1.5">{group.sessions.map(renderSessionRow)}</div>
              )}
              {group.folders.map((folder) => (
                <div key={folder.name} className="space-y-1.5 border-l border-fui-hairline pl-1">
                  <div className="font-mono text-xs uppercase text-fui-cyan">
                    [{folder.kind === 'archived' ? 'ARCHIVED' : `FOLDER // ${folder.name}`}]
                  </div>
                  <div className="space-y-1.5">{folder.sessions.map(renderSessionRow)}</div>
                </div>
              ))}
            </div>
          ))
        )}

        {hasMore && (
          <button
            type="button"
            data-testid="hermes-load-more-sessions"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="w-full border border-fui-hairline bg-fui-carbon px-2 py-1 font-mono text-xs text-fui-muted hover:border-fui-cyan disabled:opacity-50"
          >
            {loadingMore ? 'LOADING…' : '[LOAD MORE SESSIONS]'}
          </button>
        )}

        {/* Legacy local archive: open to read, no new turns */}
        <section data-testid="hermes-legacy-section" className="space-y-1.5 border-t border-fui-hairline pt-2">
          <button
            type="button"
            data-testid="hermes-legacy-toggle"
            aria-expanded={legacyExpanded}
            onClick={onToggleLegacyOpen}
            className="flex w-full items-center justify-between font-mono text-xs uppercase tracking-wider text-fui-muted hover:text-fui-stark"
          >
            <span>
              {legacyExpanded ? '▾' : '▸'} LEGACY // LOCAL ARCHIVE · READ-ONLY
            </span>
            <span className="text-fui-muted/75">[{legacySessions.length}]</span>
          </button>
          {legacyExpanded &&
            (legacySessions.length === 0 ? (
              <div className="border border-fui-hairline bg-fui-carbon p-2 font-mono text-xs text-fui-muted/75">
                No legacy sessions.
              </div>
            ) : (
              <div className="space-y-1.5">{legacySessions.map(renderLegacyRow)}</div>
            ))}
        </section>
      </div>
    </aside>
  );
}
