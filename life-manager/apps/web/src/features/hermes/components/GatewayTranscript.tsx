import React, { useEffect, useRef } from 'react';
import { MicroAnimIcon } from '@hermes/ui';
import type { McpUndoActionDto, PendingMcpApprovalDto } from '../api';
import type {
  GatewayApprovalView,
  GatewayLiveTurn,
  GatewayMessageView,
  GatewayToolActivity,
  GatewayToolCallView,
} from '../gatewayModel';
import { formatActivityTime } from '../hermesModel';
import { HermesMarkdown } from './markdown/HermesMarkdown';
import { McpApprovalCard, McpUndoCard } from './McpCards';

export interface GatewayTranscriptProps {
  messages: GatewayMessageView[];
  loading: boolean;
  turn: GatewayLiveTurn | null;
  streaming: boolean;
  sessionError: string | null;
  undoEntries: Array<McpUndoActionDto & { undone?: boolean }>;
  approvals: PendingMcpApprovalDto[];
  busyUndoId: string | null;
  undoErrors: Record<string, string>;
  undoNotes: Record<string, string>;
  busyApprovalId: string | null;
  approvalErrors: Record<string, string>;
  onUndo: (undoId: string) => void | Promise<void>;
  onApprove: (approvalId: string, payloadOverride?: unknown) => void | Promise<void>;
  onReject: (approvalId: string) => void | Promise<void>;
  onSelectCitation: (notePath: string) => void;
}

function shortId(id: string | null | undefined): string {
  if (!id) return '';
  return id.length > 14 ? `${id.slice(0, 10)}…` : id;
}

function ToolCallLine({ call }: { call: GatewayToolCallView }): React.ReactElement {
  return (
    <div
      data-testid="hermes-tool-line"
      data-tool-name={call.name}
      className="flex min-w-0 items-baseline gap-2 border-l-2 border-fui-amber bg-fui-carbon px-2 py-1 font-mono text-xs"
    >
      <span className="shrink-0 text-fui-amber">⚙ {call.name}</span>
      {call.args && <span className="min-w-0 truncate text-fui-muted">{call.args}</span>}
    </div>
  );
}

function ToolResultLine({ message }: { message: GatewayMessageView }): React.ReactElement {
  const body = message.content.trim();
  const preview = body.replace(/\s+/g, ' ').slice(0, 140);
  return (
    <details
      data-testid="hermes-tool-result-line"
      data-tool-name={message.toolName ?? ''}
      className="border-l-2 border-fui-hairline bg-fui-carbon px-2 py-1 font-mono text-xs text-fui-muted"
    >
      <summary className="cursor-pointer truncate">
        <span className="text-fui-cyan">↳ {message.toolName ?? 'tool'}</span>
        {preview ? <span className="ml-2">{preview}{body.length > 140 ? '…' : ''}</span> : <span className="ml-2">(no output)</span>}
      </summary>
      {body && (
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-fui-prose">{body}</pre>
      )}
    </details>
  );
}

const TOOL_STATUS_LABEL: Record<GatewayToolActivity['status'], string> = {
  running: 'RUNNING',
  completed: 'DONE',
  failed: 'FAILED',
};

function LiveToolLine({ tool }: { tool: GatewayToolActivity }): React.ReactElement {
  const tone =
    tool.status === 'failed'
      ? 'border-fui-vermilion text-fui-vermilion'
      : tool.status === 'completed'
        ? 'border-fui-phosphor text-fui-phosphor'
        : 'border-fui-amber text-fui-amber';
  return (
    <div
      data-testid="hermes-live-tool-line"
      data-tool-name={tool.tool}
      data-status={tool.status}
      className="flex min-w-0 items-center gap-2 border border-fui-hairline bg-fui-carbon px-2 py-1 font-mono text-xs"
    >
      <span className="shrink-0 text-fui-amber">⚙ {tool.tool}</span>
      <span className="min-w-0 flex-1 truncate text-fui-muted">{tool.preview || tool.args}</span>
      <span className={`shrink-0 border px-1.5 py-0.5 ${tone}`}>{TOOL_STATUS_LABEL[tool.status]}</span>
    </div>
  );
}

/** A gateway `approval.request`: shown read-only (no backend route answers session-chat runs yet). */
function GatewayApprovalCard({ approval }: { approval: GatewayApprovalView }): React.ReactElement {
  return (
    <div
      data-testid="hermes-gateway-approval"
      role="alert"
      className="space-y-1.5 border border-fui-orange bg-fui-carbon p-2.5 font-mono text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold uppercase text-fui-orange">⚠ APPROVAL REQUESTED // GATEWAY</span>
        {approval.runId && <span className="text-fui-muted">RUN {shortId(approval.runId)}</span>}
      </div>
      {approval.command && (
        <pre className="overflow-x-auto whitespace-pre-wrap break-words border border-fui-hairline bg-fui-panel px-2 py-1 text-fui-stark">
          {approval.command}
        </pre>
      )}
      {approval.description && <p className="text-fui-prose">{approval.description}</p>}
      {approval.choices.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-fui-muted">CHOICES:</span>
          {approval.choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled
              data-testid={`hermes-gateway-approval-choice-${choice}`}
              className="cursor-not-allowed border border-fui-hairline px-1.5 py-0.5 font-mono text-xs uppercase text-fui-muted opacity-70"
            >
              {choice}
            </button>
          ))}
        </div>
      )}
      <p data-testid="hermes-gateway-approval-note" className="text-fui-muted">
        Read-only: this page cannot answer gateway approvals yet. Answer it from the Hermes CLI or
        dashboard, or press [■ STOP] to interrupt the turn.
      </p>
    </div>
  );
}

const PHASE_LABEL: Record<GatewayLiveTurn['phase'], string> = {
  waiting: 'WAITING FOR GATEWAY…',
  streaming: 'SSE_ACTIVE',
  done: 'COMPLETE',
  error: 'FAILED',
  aborted: 'STOPPED',
};

function LiveTurn({
  turn,
  streaming,
  onSelectCitation,
}: {
  turn: GatewayLiveTurn;
  streaming: boolean;
  onSelectCitation: (notePath: string) => void;
}): React.ReactElement {
  const usage = turn.usage;
  return (
    <>
      <article
        data-testid="hermes-pending-user-turn"
        data-chat-card="user"
        className="space-y-2 border border-fui-orange bg-fui-panel p-3"
      >
        <div className="flex items-center justify-between border-b border-fui-hairline pb-1.5 font-mono text-xs">
          <span className="border border-fui-orange bg-fui-carbon px-1.5 py-0.5 font-bold uppercase text-fui-orange">
            OPERATOR // PROMPT
          </span>
          <span className="text-fui-cyan">{streaming ? 'TRANSMITTING…' : 'SENT'}</span>
        </div>
        <HermesMarkdown content={turn.userText} onSelectCitation={onSelectCitation} />
      </article>

      <article
        data-testid="hermes-live-assistant-turn"
        data-chat-card="assistant"
        data-turn-phase={turn.phase}
        aria-live="polite"
        aria-busy={streaming}
        className="space-y-2 border border-fui-cyan bg-fui-arena p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-fui-hairline pb-1.5 font-mono text-xs">
          <span className="border border-fui-cyan bg-fui-stark px-1.5 py-0.5 font-bold uppercase text-fui-carbon">
            HERMES // {streaming ? 'STREAMING' : 'RESPONSE'}
          </span>
          <span className="flex items-center gap-2">
            {turn.runId && <span className="text-fui-muted">RUN {shortId(turn.runId)}</span>}
            <span
              data-testid="hermes-live-phase"
              className={turn.phase === 'error' ? 'text-fui-vermilion' : 'text-fui-cyan'}
            >
              {turn.runStatus === 'queued' ? 'QUEUED' : PHASE_LABEL[turn.phase]}
            </span>
          </span>
        </div>

        {turn.reasoning.trim() && (
          <details
            data-testid="hermes-thinking-block"
            className="border border-fui-hairline bg-fui-carbon p-2 font-mono text-xs text-fui-muted"
          >
            <summary className="cursor-pointer font-semibold text-fui-cyan">
              REASONING // {turn.reasoning.length} CHARS
            </summary>
            <p className="mt-1.5 whitespace-pre-wrap">{turn.reasoning}</p>
          </details>
        )}

        {turn.commentary.length > 0 && (
          <details
            data-testid="hermes-commentary-block"
            className="border border-fui-hairline bg-fui-carbon p-2 font-mono text-xs text-fui-muted"
          >
            <summary className="cursor-pointer font-semibold text-fui-cream">
              COMMENTARY // {turn.commentary.length} NOTE{turn.commentary.length === 1 ? '' : 'S'}
            </summary>
            <div className="mt-1.5 space-y-1">
              {turn.commentary.map((c, i) => (
                <p key={i} className="whitespace-pre-wrap">
                  {c}
                </p>
              ))}
            </div>
          </details>
        )}

        {turn.tools.length > 0 && (
          <div className="space-y-1">
            {turn.tools.map((tool) => (
              <LiveToolLine key={tool.key} tool={tool} />
            ))}
          </div>
        )}

        {turn.approvals.map((approval) => (
          <GatewayApprovalCard key={approval.key} approval={approval} />
        ))}

        {turn.text ? (
          <div data-testid="hermes-live-reply">
            <HermesMarkdown content={turn.text} onSelectCitation={onSelectCitation} />
            {streaming && (
              <span aria-hidden="true" className="inline-block animate-pulse font-mono text-fui-cyan">
                ▍
              </span>
            )}
          </div>
        ) : (
          streaming && (
            <div className="font-mono text-xs text-fui-muted">
              {turn.tools.some((t) => t.status === 'running') ? 'Working with tools…' : 'Thinking…'}
            </div>
          )
        )}

        {usage && (
          <div
            data-testid="hermes-live-usage"
            className="border-t border-fui-hairline pt-1 font-mono text-xs text-fui-muted"
          >
            TOKENS IN {usage.inputTokens ?? '—'} · OUT {usage.outputTokens ?? '—'}
            {usage.totalTokens !== null ? ` · TOTAL ${usage.totalTokens}` : ''}
          </div>
        )}
      </article>
    </>
  );
}

export function GatewayTranscript({
  messages,
  loading,
  turn,
  streaming,
  sessionError,
  undoEntries,
  approvals,
  busyUndoId,
  undoErrors,
  undoNotes,
  busyApprovalId,
  approvalErrors,
  onUndo,
  onApprove,
  onReject,
  onSelectCitation,
}: GatewayTranscriptProps): React.ReactElement {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const now = new Date();
  const userTurns = messages.filter((m) => m.role === 'user').length + (turn ? 1 : 0);
  const toolsRunning = Boolean(turn?.tools.some((t) => t.status === 'running'));

  // Stick to the bottom (new turn, streamed content) unless the reader scrolled up.
  const stickRef = useRef(true);
  const lastTurnId = useRef<string | null>(null);
  const followKey = `${messages.length}:${turn?.text.length ?? 0}:${turn?.tools.length ?? 0}:${turn?.approvals.length ?? 0}:${turn?.commentary.length ?? 0}:${turn?.phase ?? ''}`;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (turn && turn.localId !== lastTurnId.current) stickRef.current = true;
    lastTurnId.current = turn?.localId ?? lastTurnId.current;
    if (stickRef.current) el.scrollTop = el.scrollHeight;
  }, [followKey, turn]);

  return (
    <div
      ref={scrollRef}
      onScroll={(e) => {
        const el = e.currentTarget;
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      data-testid="hermes-transcript"
      data-transcript-kind="gateway"
      className="min-h-[260px] flex-1 space-y-3 overflow-y-auto border border-fui-hairline bg-fui-carbon p-3"
    >
      <div
        data-testid="hermes-telemetry-strip"
        className="flex flex-wrap items-center justify-between gap-2 border-b border-fui-hairline pb-2 font-mono text-xs text-fui-muted"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <MicroAnimIcon variant="DOTS" size={16} active={turn?.phase === 'waiting'} ariaLabel="Waiting for the gateway" />
            <span>LLM_WAIT</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <MicroAnimIcon variant="WIFI" size={16} active={streaming} ariaLabel="Gateway SSE stream" />
            <span>SSE_STREAM</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <MicroAnimIcon variant="ICONS" size={16} active={toolsRunning} ariaLabel="Tools running" />
            <span>TOOLS</span>
          </span>
        </div>
        <span className="text-fui-cyan">TURNS: {userTurns}</span>
      </div>

      {sessionError && (
        <div
          data-testid="hermes-session-error"
          role="alert"
          className="border border-fui-vermilion bg-fui-panel px-3 py-2 font-mono text-xs text-fui-vermilion"
        >
          [SESSION] {sessionError}
        </div>
      )}

      {messages.length === 0 && !turn && (
        <div
          data-testid="hermes-transcript-empty"
          className="space-y-1.5 border border-fui-hairline bg-fui-panel p-4 font-mono text-xs text-fui-muted"
        >
          <div className="font-semibold uppercase text-fui-stark">
            {loading ? 'LOADING TRANSCRIPT…' : 'HERMES // GATEWAY SESSION READY'}
          </div>
          {!loading && (
            <p>
              Messages go to the Hermes gateway and stream back live (assistant text, tools, reasoning).
              Context hints like <span className="text-fui-cyan">@vault</span> or{' '}
              <span className="text-fui-orange">/weekly-review</span> are sent as plain text.
            </p>
          )}
        </div>
      )}

      {messages.map((msg) => {
        if (msg.role === 'tool') return <ToolResultLine key={msg.id} message={msg} />;
        if (msg.role === 'system' || msg.role === 'other') {
          return (
            <details
              key={msg.id}
              data-testid={`hermes-turn-${msg.index}`}
              className="border border-fui-hairline bg-fui-panel px-2 py-1 font-mono text-xs text-fui-muted"
            >
              <summary className="cursor-pointer uppercase">{msg.rawRole}</summary>
              <p className="mt-1 whitespace-pre-wrap">{msg.content}</p>
            </details>
          );
        }
        const isUser = msg.role === 'user';
        const bare = !isUser && !msg.content.trim() && !msg.reasoning.trim();
        if (bare) {
          return (
            <div key={msg.id} data-testid={`hermes-turn-${msg.index}`} className="space-y-1">
              {msg.toolCalls.map((tc) => (
                <ToolCallLine key={tc.id} call={tc} />
              ))}
            </div>
          );
        }
        return (
          <article
            key={msg.id}
            data-testid={`hermes-turn-${msg.index}`}
            data-chat-card={isUser ? 'user' : 'assistant'}
            className={
              isUser
                ? 'space-y-2 border border-fui-orange bg-fui-panel p-3'
                : 'space-y-2 border border-fui-cyan bg-fui-arena p-3'
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-fui-hairline pb-1.5 font-mono text-xs">
              <span
                className={
                  isUser
                    ? 'border border-fui-orange bg-fui-carbon px-1.5 py-0.5 font-bold uppercase text-fui-orange'
                    : 'border border-fui-cyan bg-fui-stark px-1.5 py-0.5 font-bold uppercase text-fui-carbon'
                }
              >
                {isUser ? 'OPERATOR // PROMPT' : 'HERMES // RESPONSE'}
              </span>
              {msg.createdAt && <span className="text-fui-muted">{formatActivityTime(msg.createdAt, now)}</span>}
            </div>
            {!isUser && msg.reasoning.trim() && (
              <details
                data-testid="hermes-thinking-block"
                className="border border-fui-hairline bg-fui-carbon p-2 font-mono text-xs text-fui-muted"
              >
                <summary className="cursor-pointer font-semibold text-fui-cyan">
                  REASONING // {msg.reasoning.length} CHARS
                </summary>
                <p className="mt-1.5 whitespace-pre-wrap">{msg.reasoning}</p>
              </details>
            )}
            {msg.content.trim() && <HermesMarkdown content={msg.content} onSelectCitation={onSelectCitation} />}
            {msg.toolCalls.length > 0 && (
              <div className="space-y-1">
                {msg.toolCalls.map((tc) => (
                  <ToolCallLine key={tc.id} call={tc} />
                ))}
              </div>
            )}
          </article>
        );
      })}

      {turn && <LiveTurn turn={turn} streaming={streaming} onSelectCitation={onSelectCitation} />}

      {(approvals.some((a) => a.status === 'pending') || undoEntries.length > 0) && (
        <section data-testid="hermes-mcp-action-ledger" className="space-y-2 border-t border-fui-hairline pt-2">
          <div className="font-mono text-xs font-semibold uppercase tracking-wider text-fui-muted">
            MCP // APPROVALS & UNDO (ALL SESSIONS)
          </div>
          {approvals.map((approval) => (
            <McpApprovalCard
              key={approval.id}
              approval={approval}
              busy={busyApprovalId === approval.id}
              errorMessage={approvalErrors[approval.id] ?? null}
              onApprove={onApprove}
              onReject={onReject}
            />
          ))}
          {undoEntries.map((entry) => (
            <McpUndoCard
              key={entry.id}
              entry={entry}
              busy={busyUndoId === entry.id}
              errorMessage={undoErrors[entry.id] ?? null}
              statusNote={undoNotes[entry.id] ?? null}
              onUndo={onUndo}
            />
          ))}
        </section>
      )}

      {turn?.error && (
        <div
          data-testid="hermes-stream-error"
          role="alert"
          className="border border-fui-vermilion bg-fui-panel px-3 py-2 font-mono text-xs text-fui-vermilion"
        >
          [STREAM_ERROR] {turn.error}
        </div>
      )}
    </div>
  );
}
