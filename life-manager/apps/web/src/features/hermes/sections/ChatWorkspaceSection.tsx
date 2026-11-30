import React from 'react';
import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { Composer } from '../components/Composer';
import { ThinkingOrbPanel } from '../components/ThinkingOrbPanel';
import { Transcript } from '../components/Transcript';
import type { HermesActions } from '../hooks/useHermesActions';
import type { HermesData } from '../hooks/useHermesData';

export interface ChatWorkspaceSectionProps {
  data: HermesData;
  actions: HermesActions;
}

/**
 * Center region: gateway status, HIGH_LEVEL_PLAN and inspector toggles, the Thinking Orb,
 * the transcript with MCP undo / approval cards, and the composer.
 */
export function ChatWorkspaceSection({
  data,
  actions,
}: ChatWorkspaceSectionProps): React.ReactElement {
  const {
    activeSessionKey,
    draft,
    setDraft,
    inspectorOpen,
    setInspectorOpen,
    busyUndoId,
    undoErrors,
    undoNotes,
    busyApprovalId,
    approvalErrors,
    turn,
    lastCompleted,
    stop,
    isStreaming,
    activeSessionSummary,
    messages,
    parsedDraft,
    mergedUndoEntries,
    mergedApprovals,
    gatewayMode,
    isGatewayOnline,
    orbVisible,
    latestThinkingText,
    latestToolCalls,
  } = data;
  const {
    handleToggleHighLevelMode,
    handleForkSession,
    handleSend,
    handleUndo,
    handleApprove,
    handleReject,
    handleSelectCitation,
  } = actions;

  return (
    <FuiPanel
      className="flex flex-col min-h-0 overflow-hidden"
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
                  ? 'border-fui-green bg-fui-bg-carbon text-fui-green'
                  : 'border-fui-orange bg-fui-bg-carbon text-fui-orange'
              }`}
            >
              {isGatewayOnline ? 'GATEWAY: ONLINE' : 'GATEWAY: OFFLINE_MOCK'}
            </span>

            <button
              type="button"
              data-testid="high-level-plan-toggle"
              aria-label="Toggle High-Level Thinking Orb"
              aria-pressed={orbVisible}
              onClick={() => void handleToggleHighLevelMode()}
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
              aria-expanded={inspectorOpen}
              onClick={() => setInspectorOpen((v) => !v)}
              className={`border px-2.5 py-1 font-mono text-xs font-semibold ${
                inspectorOpen
                  ? 'border-fui-cyan bg-fui-bg-elevated text-fui-cyan'
                  : 'border-fui-border bg-fui-bg-carbon text-fui-text-secondary hover:border-fui-cyan'
              }`}
            >
              [VAULT & /MCP INSPECTOR]
            </button>
          </div>
        ),
      }}
    >
      <div className="flex flex-1 flex-col gap-3 min-h-0 overflow-y-auto">
        {orbVisible && (
          <ThinkingOrbPanel
            streaming={isStreaming}
            thinkingText={latestThinkingText}
            activeMentions={
              turn?.requestedMentions && turn.requestedMentions.length > 0
                ? turn.requestedMentions
                : parsedDraft.mentions
            }
            activeSlashCommand={turn?.slashCommand ?? parsedDraft.slashCommand}
            toolCalls={latestToolCalls}
            messageCount={messages.length}
            sessionOrigin={activeSessionSummary?.origin ?? 'hermes_view'}
            orbState={turn?.orbState ?? lastCompleted?.orbState ?? null}
          />
        )}

        <Transcript
          messages={messages}
          streaming={isStreaming}
          pendingUserText={turn ? turn.userText : null}
          thinkingText={turn?.thinkingText ?? ''}
          replyText={turn?.text ?? ''}
          liveToolCalls={turn?.toolCalls ?? []}
          errorText={turn?.error?.message ?? null}
          undoEntries={mergedUndoEntries}
          approvals={mergedApprovals}
          busyUndoId={busyUndoId}
          undoErrors={undoErrors}
          undoNotes={undoNotes}
          busyApprovalId={busyApprovalId}
          approvalErrors={approvalErrors}
          onUndo={handleUndo}
          onApprove={handleApprove}
          onReject={handleReject}
          onForkFromTurn={(turnIdx) => handleForkSession(activeSessionKey, turnIdx)}
          onSelectCitation={handleSelectCitation}
        />

        <Composer
          value={draft}
          onChange={setDraft}
          onSend={handleSend}
          onAbort={stop}
          streaming={isStreaming}
        />
      </div>
    </FuiPanel>
  );
}
