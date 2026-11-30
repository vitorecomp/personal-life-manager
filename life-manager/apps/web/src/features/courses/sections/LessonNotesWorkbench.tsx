import React from 'react';
import { FuiButton, FuiInput, FUI_TOKENS } from '@hermes/ui';
import { LESSON_STATUS_ORDER, type CourseLesson } from '../api';
import type { CoursesData } from '../hooks/useCoursesData';

export interface LessonNotesWorkbenchProps {
  data: CoursesData;
  activeLesson: CourseLesson;
}

/** Syllabus workbench: active lesson status switcher and takeaway notes editor. */
export function LessonNotesWorkbench({ data, activeLesson }: LessonNotesWorkbenchProps) {
  const {
    setStatusMessage,
    lessonSummaryDraft,
    setLessonSummaryDraft,
    patchLessonStatusMutation,
    updateLessonMutation,
  } = data;

  return (
    <div
      data-testid="active-lesson-workbench"
      style={{
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        padding: '10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        fontFamily: FUI_TOKENS.fontMono,
        fontSize: '12px',
        borderRadius: '0px',
      }}
    >
      <div style={{ color: FUI_TOKENS.accentPhosphor, fontWeight: 700 }}>
        LESSON DISTILLATION NOTES // {activeLesson.title}
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
        {LESSON_STATUS_ORDER.map((st) => (
          <button
            key={st}
            type="button"
            onClick={async () => {
              try {
                await patchLessonStatusMutation.mutateAsync({
                  lessonId: activeLesson.id,
                  status: st,
                });
              } catch {
                // Ignore
              }
            }}
            style={{
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              padding: '4px 8px',
              backgroundColor:
                activeLesson.status === st
                  ? FUI_TOKENS.accentPhosphor
                  : FUI_TOKENS.bgCarbon,
              color:
                activeLesson.status === st
                  ? FUI_TOKENS.bgCarbon
                  : FUI_TOKENS.inkStark,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              cursor: 'pointer',
              borderRadius: '0px',
            }}
          >
            {st.toUpperCase()}
          </button>
        ))}
      </div>
      <FuiInput
        label="KEY TAKEAWAYS & SUMMARY"
        placeholder="Distilled mental models and key invariants..."
        value={lessonSummaryDraft}
        onChange={(e) => setLessonSummaryDraft(e.target.value)}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
        <FuiButton
          type="button"
          size="sm"
          variant="primary"
          data-testid="save-lesson-summary-btn"
          onClick={async () => {
            try {
              await updateLessonMutation.mutateAsync({
                lessonId: activeLesson.id,
                payload: { key_summary_md: lessonSummaryDraft },
              });
              setStatusMessage(`Saved takeaways for "${activeLesson.title}".`);
            } catch {
              // Ignore error
            }
          }}
        >
          SAVE TAKEAWAYS
        </FuiButton>
      </div>
    </div>
  );
}
