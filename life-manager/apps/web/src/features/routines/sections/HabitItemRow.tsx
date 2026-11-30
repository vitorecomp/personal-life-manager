import React from 'react';
import { FuiBadge, FuiButton, FUI_TOKENS } from '@hermes/ui';
import type { RoutineItem } from '../api';
import type { RoutinesData } from '../hooks/useRoutinesData';
import { formatQuantitativeHabitProgress, isItemMvdIncluded } from '../routinesModel';

export type HabitItemRowProps = {
  item: RoutineItem;
} & Pick<
  RoutinesData,
  | 'todayLogsByItemId'
  | 'streaksByItemId'
  | 'quantDrafts'
  | 'setQuantDrafts'
  | 'handleQuickLogHabit'
  | 'deleteItemMutation'
>;

/** One habit step of a routine stack: badges, quantitative input + progress, check-off buttons. */
export function HabitItemRow({
  item,
  todayLogsByItemId,
  streaksByItemId,
  quantDrafts,
  setQuantDrafts,
  handleQuickLogHabit,
  deleteItemMutation,
}: HabitItemRowProps) {
  const existingLog = todayLogsByItemId.get(item.id) ?? null;
  const streakInfo = streaksByItemId.get(item.id) ?? {
    currentStreak: 0,
    longestStreak: 0,
    rate30d: 0,
  };
  const quantProgress = formatQuantitativeHabitProgress(item, existingLog);
  const isMvd = isItemMvdIncluded(item);
  const currentStatus = existingLog?.status ?? null;

  return (
    <div
      data-testid={`routine-habit-row-${item.id}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px 12px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        border: `1px solid ${
          currentStatus === 'completed'
            ? FUI_TOKENS.accentPhosphor
            : currentStatus === 'partial'
              ? FUI_TOKENS.accentCyan
              : FUI_TOKENS.borderHairline
        }`,
        borderRadius: '0px',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          borderRadius: '0px',
        }}
      >
        {/* Left: Habit Title & Metadata Badges */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <span
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '13px',
              fontWeight: 700,
              color:
                currentStatus === 'completed'
                  ? FUI_TOKENS.accentPhosphor
                  : FUI_TOKENS.inkStark,
              borderRadius: '0px',
            }}
          >
            {item.title}
          </span>
          <FuiBadge tone="cyan">{item.tracking_type.toUpperCase()}</FuiBadge>
          <FuiBadge tone="muted">{item.frequency_type.toUpperCase()}</FuiBadge>
          <FuiBadge tone="amber">{item.estimated_minutes}M</FuiBadge>
          {isMvd && <FuiBadge tone="phosphor">MVD</FuiBadge>}
          <FuiBadge tone="orange">
            STREAK: {streakInfo.currentStreak}D (BEST {streakInfo.longestStreak}D)
          </FuiBadge>
          {currentStatus && (
            <FuiBadge
              tone={
                currentStatus === 'completed'
                  ? 'phosphor'
                  : currentStatus === 'partial'
                    ? 'cyan'
                    : 'amber'
              }
              solid
            >
              {currentStatus.toUpperCase()}
            </FuiBadge>
          )}
        </div>

        {/* Right: Quantitative Input & Checkoff Buttons */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '6px',
            borderRadius: '0px',
          }}
        >
          {quantProgress.isQuantitative && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                borderRadius: '0px',
              }}
            >
              <input
                type="number"
                step="0.5"
                aria-label={`Quantitative value for ${item.title}`}
                value={
                  quantDrafts[item.id] !== undefined
                    ? quantDrafts[item.id]
                    : existingLog?.numeric_value !== null &&
                        existingLog?.numeric_value !== undefined
                      ? String(existingLog.numeric_value)
                      : ''
                }
                onChange={(e) =>
                  setQuantDrafts((prev) => ({
                    ...prev,
                    [item.id]: e.target.value,
                  }))
                }
                placeholder={quantProgress.formattedTarget}
                data-testid={`habit-quant-input-${item.id}`}
                style={{
                  width: '76px',
                  minHeight: '30px',
                  padding: '2px 6px',
                  backgroundColor: FUI_TOKENS.bgPanel,
                  color: FUI_TOKENS.inkStark,
                  border: `1px solid ${FUI_TOKENS.borderHairline}`,
                  fontFamily: FUI_TOKENS.fontMono,
                  fontSize: '12px',
                  borderRadius: '0px',
                }}
              />
              <span
                data-testid={`habit-quant-readout-${item.id}`}
                style={{
                  fontFamily: FUI_TOKENS.fontMono,
                  fontSize: '12px',
                  color: FUI_TOKENS.accentCyan,
                  borderRadius: '0px',
                }}
              >
                {quantProgress.formattedReadout}
              </span>
            </div>
          )}

          <FuiButton
            size="sm"
            variant={currentStatus === 'completed' ? 'primary' : 'secondary'}
            onClick={() => handleQuickLogHabit(item, 'completed')}
            data-testid={`habit-complete-btn-${item.id}`}
          >
            ✓ COMPLETE
          </FuiButton>
          <FuiButton
            size="sm"
            variant={currentStatus === 'partial' ? 'cyan' : 'secondary'}
            onClick={() => handleQuickLogHabit(item, 'partial')}
            data-testid={`habit-partial-btn-${item.id}`}
          >
            ◐ PARTIAL
          </FuiButton>
          <FuiButton
            size="sm"
            variant={currentStatus === 'skipped' ? 'danger' : 'secondary'}
            onClick={() => handleQuickLogHabit(item, 'skipped')}
            data-testid={`habit-skip-btn-${item.id}`}
          >
            ⏭ SKIP
          </FuiButton>
          <button
            type="button"
            onClick={() => deleteItemMutation.mutate(item.id)}
            aria-label={`Delete habit ${item.title}`}
            style={{
              minHeight: '28px',
              padding: '4px 8px',
              backgroundColor: 'transparent',
              color: FUI_TOKENS.inkMuted,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              cursor: 'pointer',
              borderRadius: '0px',
            }}
          >
            ✕
          </button>
        </div>
      </div>

      {/* Quantitative Progress Bar */}
      {quantProgress.isQuantitative && (
        <div
          style={{
            width: '100%',
            height: '5px',
            backgroundColor: FUI_TOKENS.bgPanel,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            borderRadius: '0px',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${quantProgress.completionPct}%`,
              height: '100%',
              backgroundColor:
                quantProgress.completionPct >= 100
                  ? FUI_TOKENS.accentPhosphor
                  : FUI_TOKENS.accentCyan,
              borderRadius: '0px',
            }}
          />
        </div>
      )}
    </div>
  );
}
