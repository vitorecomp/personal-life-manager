import React, { useMemo, useState } from 'react';
import { usePrivacyMask } from '@hermes/ui';
import { endSession, handSessionToKnight, recruitAsNewKnight } from '../api';
import type { GuildKnight, GuildVisitor, KnightDraft } from '../guildTypes';
import { MASKED_TEXT, visitorLook, visitorTitle } from '../guildModel';
import { useGuildAction } from '../hooks/useGuildActions';
import { useVisitorChat } from '../hooks/useLiveStreams';
import { messageText, type TranscriptEntry } from '../live/transcript';
import { hermesSessionHref } from './KnightPanel';
import { Portrait } from './Portrait';
import { TranscriptView } from './TranscriptView';

export interface VisitorPanelProps {
  visitor: GuildVisitor;
  knights: readonly GuildKnight[];
  onClose: () => void;
  /** Opens the forge prefilled with the knight drafted from this session. */
  onRecruitDraft: (draft: KnightDraft, sessionId: string) => void;
}

/**
 * A visitor (a gateway session no knight owns): its latest messages, a streaming chat, [END], and
 * recruiting it — as a new knight (the forge opens prefilled) or handed to a knight as a quest.
 */
export function VisitorPanel({ visitor, knights, onClose, onRecruitDraft }: VisitorPanelProps): React.ReactElement {
  const { isMasked } = usePrivacyMask();
  const { busy, run } = useGuildAction();
  const { messagesQuery, live, send, sending, error } = useVisitorChat(visitor.session_id);
  const [message, setMessage] = useState('');
  const [handTo, setHandTo] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);

  const history: TranscriptEntry[] = useMemo(
    () =>
      (messagesQuery.data ?? [])
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m, i) => ({
          id: `m-${m.id ?? i}`,
          kind: m.role === 'user' ? ('user' as const) : ('assistant' as const),
          text: messageText(m.content),
        }))
        .filter((e) => e.text.trim()),
    [messagesQuery.data],
  );
  const entries = [...history, ...live.entries];
  const title = visitorTitle(visitor, isMasked);
  const chosen = knights.find((k) => k.id === handTo);

  return (
    <aside className="guild-panel" data-testid="guild-visitor-panel" aria-label="Visitor panel">
      <div className="guild-panel__head">
        <Portrait look={visitorLook(visitor)} size={64} alt="Visitor portrait" />
        <div className="guild-panel__title">
          <strong data-testid="guild-visitor-title">{title}</strong>
          <span className="guild-panel__sub">
            VISITOR · {visitor.look} · {(visitor.source || 'gateway').toLowerCase()}
          </span>
          <span className="guild-panel__sub">{isMasked ? MASKED_TEXT : visitor.session_id}</span>
        </div>
        <button type="button" className="guild-btn guild-btn--icon guild-btn--ghost" aria-label="Close panel" data-testid="guild-panel-close" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="guild-panel__scroll">
        <div className="guild-section">
          <span className="guild-section__title">
            <span>CONVERSATION</span>
            <a className="guild-link" href={hermesSessionHref(visitor.session_id)} data-testid="guild-open-hermes">
              OPEN IN HERMES ↗
            </a>
          </span>
          <TranscriptView
            entries={entries}
            masked={isMasked}
            empty={messagesQuery.isLoading ? 'Loading the conversation…' : messagesQuery.isError ? 'Could not load the messages.' : 'No messages yet.'}
            testId="guild-visitor-transcript"
          />
          {error && <span className="guild-note" style={{ color: '#EB4511' }}>{error}</span>}
          <textarea
            className="guild-textarea"
            aria-label="Message to the visitor's session"
            data-testid="guild-visitor-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && message.trim() && !sending) {
                e.preventDefault();
                void send(message.trim()).then(() => setMessage(''));
              }
            }}
            placeholder="Continue this conversation…"
            rows={2}
          />
          <div className="guild-row">
            <button
              type="button"
              className="guild-btn guild-btn--primary"
              data-testid="guild-visitor-send"
              disabled={!message.trim() || sending}
              onClick={() => {
                const text = message.trim();
                setMessage('');
                void send(text);
              }}
            >
              {sending ? '[… REPLYING]' : '[➤ SEND]'}
            </button>
          </div>
        </div>

        <div className="guild-section">
          <span className="guild-section__title">RECRUIT</span>
          <button
            type="button"
            className="guild-btn guild-btn--gold"
            data-testid="guild-recruit-new"
            disabled={busy !== null}
            onClick={async () => {
              const draft = await run('recruit', () => recruitAsNewKnight(visitor.session_id), 'Draft ready: review it in the forge.');
              if (draft) onRecruitDraft(draft, visitor.session_id);
            }}
          >
            [★ RECRUIT AS NEW KNIGHT]
          </button>
          <div className="guild-row" style={{ flexWrap: 'nowrap' }}>
            <select className="guild-select" aria-label="Knight to hand the session to" data-testid="guild-hand-to-select" value={handTo} onChange={(e) => setHandTo(e.target.value)}>
              <option value="">Hand to knight…</option>
              {knights.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.is_champion ? '◆ ' : ''}
                  {k.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="guild-btn"
              data-testid="guild-hand-to-btn"
              disabled={!handTo || busy !== null}
              onClick={() =>
                run('hand', () => handSessionToKnight(visitor.session_id, handTo), `Handed to ${chosen?.name ?? 'the knight'}: the quest is on the board.`).then((r) => {
                  if (r !== undefined) setHandTo('');
                })
              }
            >
              [HAND TO KNIGHT]
            </button>
          </div>
        </div>

        <div className="guild-section">
          <span className="guild-section__title">SESSION</span>
          {confirmEnd ? (
            <div className="guild-confirm" data-testid="guild-end-confirm">
              End this session? The gateway deletes its transcript.
              <div className="guild-row">
                <button
                  type="button"
                  className="guild-btn guild-btn--danger"
                  data-testid="guild-end-confirm-btn"
                  disabled={busy !== null}
                  onClick={async () => {
                    await run('end', () => endSession(visitor.session_id), 'Session ended; the visitor leaves.');
                    setConfirmEnd(false);
                    onClose();
                  }}
                >
                  [END SESSION]
                </button>
                <button type="button" className="guild-btn" onClick={() => setConfirmEnd(false)}>
                  [KEEP]
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="guild-btn guild-btn--danger" data-testid="guild-end-btn" onClick={() => setConfirmEnd(true)}>
              [END]
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
