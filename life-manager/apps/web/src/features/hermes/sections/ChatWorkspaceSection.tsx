import React from 'react';
import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { Composer } from '../components/Composer';
import { GatewayTranscript } from '../components/GatewayTranscript';
import { SourceBadge } from '../components/SessionRail';
import { ThinkingOrbPanel } from '../components/ThinkingOrbPanel';
import { Transcript } from '../components/Transcript';
import { MASKED_TITLE } from '../gatewayModel';
import type { HermesActions } from '../hooks/useHermesActions';
import type { HermesData } from '../hooks/useHermesData';

export interface ChatWorkspaceSectionProps {
  data: HermesData;
  actions: HermesActions;
}

const noop = () => undefined;

/**
 * Center region: gateway status, the session's source / fork / Thinking Orb / inspector controls,
 * the transcript (a gateway session streaming live, or a read-only legacy session) and the composer.
 */
export function ChatWorkspaceSection({ data, actions }: ChatWorkspaceSectionProps): React.ReactElement {
  const {
    selection,
    activeGatewayId,
    activeGatewaySession,
    activeLegacyKey,
    activeTitle,
    isMasked,
    turn,
    isStreaming,
    isBusy,
    gatewayMode,
    isGatewayOnline,
    orbVisible,
    parsedDraft,
  } = data;
  const isLegacy = selection?.kind === 'legacy';
  const shownTitle = activeTitle ? (isMasked ? MASKED_TITLE : activeTitle) : '';

  return (
    <FuiPanel
      data-testid="hermes-workspace"
      // FuiPanel's body is a plain block: make it the bounded flex column the transcript scrolls in.
      className="flex flex-col min-h-0 overflow-hidden [&>[data-fui-part=panel-body]]:flex [&>[data-fui-part=panel-body]]:min-h-0 [&>[data-fui-part=panel-body]]:flex-1 [&>[data-fui-part=panel-body]]:flex-col"
      headerTitle="HERMES // INTELLIGENCE WORKSPACE"
      headerProps={{
        title: 'HERMES // INTELLIGENCE WORKSPACE',
        code: 'MOD_04',
        accent: 'orange',
        actions: (
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="hermes-gateway-status"
              data-gateway-mode={gatewayMode}
              className={`border px-2 py-1 font-mono text-xs font-semibold ${
                isGatewayOnline
                  ? 'border-fui-phosphor bg-fui-carbon text-fui-phosphor'
                  : 'border-fui-orange bg-fui-carbon text-fui-orange'
              }`}
            >
              {isGatewayOnline ? 'GATEWAY: ONLINE' : `GATEWAY: ${String(gatewayMode).toUpperCase()}`}
            </span>

            {activeGatewayId && (
              <button
                type="button"
                data-testid="hermes-fork-session"
                title="Branch this transcript into a new gateway session"
                disabled={isBusy}
                onClick={() => void actions.handleForkSession(activeGatewayId)}
                className="border border-fui-cyan bg-fui-carbon px-2.5 py-1 font-mono text-xs font-semibold text-fui-cyan hover:bg-fui-arena disabled:opacity-50"
              >
                ⑂ FORK
              </button>
            )}

            <button
              type="button"
              data-testid="high-level-plan-toggle"
              aria-label="Toggle High-Level Thinking Orb"
              aria-pressed={orbVisible}
              onClick={actions.handleToggleOrb}
              style={{
                padding: '4px 10px',
                fontSize: '12px',
                fontFamily: FUI_TOKENS.fontMono,
                fontWeight: 700,
                backgroundColor: orbVisible ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgCarbon,
                color: orbVisible ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                border: `1px solid ${FUI_TOKENS.accentOrange}`,
                cursor: 'pointer',
                borderRadius: '0px',
              }}
            >
              HIGH_LEVEL_PLAN
            </button>

            <button
              type="button"
              data-testid="hermes-vault-drawer-toggle"
              aria-label="Toggle Vault Source and Tool Inspector"
              aria-expanded={data.inspectorOpen}
              onClick={() => data.setInspectorOpen((v) => !v)}
              className={`border px-2.5 py-1 font-mono text-xs font-semibold ${
                data.inspectorOpen
                  ? 'border-fui-cyan bg-fui-arena text-fui-cyan'
                  : 'border-fui-hairline bg-fui-carbon text-fui-muted hover:border-fui-cyan'
              }`}
            >
              [VAULT & TOOL INSPECTOR]
            </button>
          </div>
        ),
      }}
    >
      <div className="flex flex-1 flex-col gap-3 min-h-0 overflow-y-auto">
        {/* Session context strip */}
        <div
          data-testid="hermes-session-context"
          className="flex flex-wrap items-center gap-2 border border-fui-hairline bg-fui-carbon px-2.5 py-1.5 font-mono text-xs"
        >
          {isLegacy ? (
            <span className="border border-fui-muted px-1.5 py-0.5 font-semibold text-fui-muted">LEGACY</span>
          ) : activeGatewaySession ? (
            <SourceBadge source={activeGatewaySession.source} testId="hermes-active-source" />
          ) : (
            <span className="border border-fui-orange px-1.5 py-0.5 font-semibold text-fui-orange">NEW CHAT</span>
          )}
          <span data-testid="hermes-active-title" className="min-w-0 flex-1 truncate text-fui-stark">
            {shownTitle ||
              (activeGatewayId
                ? 'Untitled session'
                : isLegacy
                  ? activeLegacyKey
                  : 'Type a message: a gateway session is created on send')}
          </span>
          {activeGatewaySession?.owner_agent_slug && (
            <span className="text-fui-muted">KNIGHT // {activeGatewaySession.owner_agent_slug}</span>
          )}
          {activeGatewaySession?.parent_session_id && (
            <span className="text-fui-muted" title={activeGatewaySession.parent_session_id}>
              ⑂ FORKED
            </span>
          )}
        </div>

        {orbVisible && (
          <ThinkingOrbPanel
            streaming={isStreaming}
            thinkingText={data.latestThinkingText}
            activeMentions={parsedDraft.mentions}
            activeSlashCommand={parsedDraft.slashCommand}
            toolCalls={data.latestToolCalls}
            messageCount={isLegacy ? data.legacyMessages.length : data.gatewayMessages.length}
            sessionOrigin={
              isLegacy ? data.activeLegacySession?.origin ?? 'hermes_view' : activeGatewaySession?.origin ?? 'hermes_view'
            }
            orbState={null}
          />
        )}

        {isLegacy ? (
          <>
            <div
              data-testid="hermes-legacy-readonly-banner"
              role="note"
              className="border border-fui-muted bg-fui-carbon px-3 py-2 font-mono text-xs text-fui-muted"
            >
              LEGACY // LOCAL ARCHIVE — read-only. This transcript predates the gateway; start a{' '}
              <button
                type="button"
                data-testid="hermes-legacy-new-chat"
                onClick={() => void data.handleCreateNewSession()}
                className="border border-fui-orange px-1.5 py-0.5 font-mono text-xs text-fui-orange"
              >
                + NEW_CHAT
              </button>{' '}
              to continue on the gateway.
            </div>
            <Transcript
              messages={data.legacyMessages}
              streaming={false}
              pendingUserText={null}
              thinkingText=""
              replyText=""
              liveToolCalls={[]}
              errorText={null}
              undoEntries={[]}
              approvals={[]}
              busyUndoId={null}
              undoErrors={{}}
              undoNotes={{}}
              busyApprovalId={null}
              approvalErrors={{}}
              onUndo={noop}
              onApprove={noop}
              onReject={noop}
              onSelectCitation={actions.handleSelectCitation}
            />
          </>
        ) : (
          <GatewayTranscript
            messages={data.gatewayMessages}
            loading={data.gatewayMessagesLoading || data.resolvingLink}
            turn={turn}
            streaming={isStreaming}
            sessionError={data.gatewaySessionError}
            undoEntries={data.mergedUndoEntries}
            approvals={data.mergedApprovals}
            busyUndoId={data.busyUndoId}
            undoErrors={data.undoErrors}
            undoNotes={data.undoNotes}
            busyApprovalId={data.busyApprovalId}
            approvalErrors={data.approvalErrors}
            onUndo={actions.handleUndo}
            onApprove={actions.handleApprove}
            onReject={actions.handleReject}
            onSelectCitation={actions.handleSelectCitation}
          />
        )}

        <Composer
          value={data.draft}
          onChange={data.setDraft}
          onSend={actions.handleSend}
          onAbort={data.stop}
          streaming={isStreaming}
          disabled={isLegacy}
          disabledReason="Legacy sessions are read-only: open a gateway session or start a new chat."
        />
      </div>
    </FuiPanel>
  );
}
