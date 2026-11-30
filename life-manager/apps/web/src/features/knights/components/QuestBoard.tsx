import React, { useEffect, useState } from 'react';
import { cancelQuest, moveQuest } from '../api';
import type { AgentQuest } from '../guildTypes';
import { moveItem } from '../guildModel';
import { useGuildAction } from '../hooks/useGuildActions';

const SOURCE_LABEL: Record<string, string> = {
  manual: 'manual',
  cron: 'cron',
  event: 'event',
  webhook: 'webhook',
  council: 'council',
  recruit: 'recruit',
};

/**
 * The queued quests in board order. Drag a quest (or use ▲ ▼) to move it: `PATCH /api/quests/{id}`
 * gets the quest it now sits before (`null` at the end). [✕] cancels it.
 */
export function QuestBoard({
  quests,
  showKnight = true,
  reorderable = true,
  testId = 'guild-quest-board',
}: {
  quests: readonly AgentQuest[];
  showKnight?: boolean;
  /** Positions are board-wide: only the full board can reorder. */
  reorderable?: boolean;
  testId?: string;
}): React.ReactElement {
  const { busy, run } = useGuildAction();
  const [order, setOrder] = useState<AgentQuest[]>(() => [...quests]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const signature = quests.map((q) => `${q.id}:${q.position}`).join('|');
  useEffect(() => {
    setOrder([...quests]);
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (questId: string, to: number) => {
    const from = order.findIndex((q) => q.id === questId);
    if (from === -1 || from === to || to < 0 || to >= order.length) return;
    const next = moveItem(order, from, to);
    setOrder(next);
    const before = next[to + 1]?.id ?? null;
    void run('move', () => moveQuest(questId, before));
  };

  if (order.length === 0) {
    return (
      <div className="guild-empty" data-testid={`${testId}-empty`}>
        The quest board is empty.
      </div>
    );
  }

  return (
    <ol className="guild-list" data-testid={testId} aria-label="Queued quests">
      {order.map((q, index) => (
        <li
          key={q.id}
          className={`guild-item guild-item--drag${dragId === q.id ? ' guild-item--dragging' : ''}${overId === q.id && dragId !== q.id ? ' guild-item--over' : ''}`}
          data-testid={`guild-quest-${q.id}`}
          draggable={reorderable}
          onDragStart={(e) => {
            setDragId(q.id);
            try {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', q.id);
            } catch {
              // jsdom has no real DataTransfer
            }
          }}
          onDragOver={(e) => {
            if (!reorderable) return;
            e.preventDefault();
            if (overId !== q.id) setOverId(q.id);
          }}
          onDragLeave={() => setOverId((cur) => (cur === q.id ? null : cur))}
          onDrop={(e) => {
            e.preventDefault();
            const id = dragId ?? (() => {
              try {
                return e.dataTransfer.getData('text/plain');
              } catch {
                return '';
              }
            })();
            setDragId(null);
            setOverId(null);
            if (id) move(id, index);
          }}
          onDragEnd={() => {
            setDragId(null);
            setOverId(null);
          }}
        >
          {reorderable && (
            <span className="guild-item__grip" aria-hidden="true">
              ⋮⋮
            </span>
          )}
          <span className="guild-mono" style={{ color: '#8A909E', minWidth: 18 }}>
            {index + 1}.
          </span>
          <span className="guild-item__main">
            <span className="guild-item__title" title={q.input}>
              {q.title || q.input}
            </span>
            <span className="guild-item__meta">
              {showKnight ? `${q.agent_name || q.agent_slug} · ` : ''}
              {SOURCE_LABEL[q.source] ?? q.source}
              {q.last_error ? ` · ${q.last_error}` : ''}
            </span>
          </span>
          {reorderable && (
          <button
            type="button"
            className="guild-btn guild-btn--icon guild-btn--ghost"
            aria-label={`Move ${q.title} up`}
            data-testid={`guild-quest-up-${q.id}`}
            disabled={index === 0 || busy !== null}
            onClick={() => move(q.id, index - 1)}
          >
            ▲
          </button>
          )}
          {reorderable && (
          <button
            type="button"
            className="guild-btn guild-btn--icon guild-btn--ghost"
            aria-label={`Move ${q.title} down`}
            data-testid={`guild-quest-down-${q.id}`}
            disabled={index === order.length - 1 || busy !== null}
            onClick={() => move(q.id, index + 1)}
          >
            ▼
          </button>
          )}
          <button
            type="button"
            className="guild-btn guild-btn--icon guild-btn--danger"
            aria-label={`Cancel ${q.title}`}
            data-testid={`guild-quest-cancel-${q.id}`}
            disabled={busy !== null}
            onClick={() => {
              setOrder(order.filter((x) => x.id !== q.id));
              void run('cancel', () => cancelQuest(q.id), `Cancelled “${q.title}”.`);
            }}
          >
            ✕
          </button>
        </li>
      ))}
    </ol>
  );
}
