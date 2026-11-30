import React from 'react';
import { FuiBadge, FUI_TOKENS } from '@hermes/ui';
import { nextLessonStatus, type CourseSyllabusResponse } from '../api';
import type { CoursesData } from '../hooks/useCoursesData';

export interface SyllabusModuleTreeProps {
  data: CoursesData;
  selectedSyllabus: CourseSyllabusResponse;
}

/** Syllabus workbench left column: modules -> lessons tree with per-lesson status/timer/quiz actions. */
export function SyllabusModuleTree({ data, selectedSyllabus }: SyllabusModuleTreeProps) {
  const {
    setActiveLessonId,
    setLessonSummaryDraft,
    activeLesson,
    patchLessonStatusMutation,
    handleStartStudyTimer,
    handleQuizInHermes,
  } = data;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
          fontFamily: FUI_TOKENS.fontMono,
          fontSize: '12px',
        }}
      >
        <span style={{ color: FUI_TOKENS.accentCyan, fontWeight: 700 }}>
          MODULES & LESSONS ({selectedSyllabus.modules.length} MODULES)
        </span>
        <span style={{ color: FUI_TOKENS.inkMuted }}>
          REMAINING: {selectedSyllabus.remaining_minutes}M · 28D VELOCITY: {selectedSyllabus.weekly_study_minutes_28d}M/WK
        </span>
      </div>

      {selectedSyllabus.modules.length === 0 ? (
        <div
          style={{
            padding: '12px',
            backgroundColor: FUI_TOKENS.bgPanel,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.inkMuted,
            borderRadius: '0px',
          }}
        >
          No modules imported yet. Paste a Markdown syllabus outline or add a module on the right.
        </div>
      ) : (
        selectedSyllabus.modules.map((mod) => (
          <div
            key={mod.id}
            data-testid={`syllabus-module-${mod.id}`}
            style={{
              backgroundColor: FUI_TOKENS.bgPanel,
              border: `1px solid ${FUI_TOKENS.borderHairline}`,
              padding: '10px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              borderRadius: '0px',
            }}
          >
            <div
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                fontWeight: 700,
                color: FUI_TOKENS.accentOrange,
              }}
            >
              {mod.title} ({mod.lessons.length} LESSONS)
            </div>

            {mod.lessons.map((lesson) => {
              const nextSt = nextLessonStatus(lesson.status);
              return (
                <div
                  key={lesson.id}
                  data-testid={`syllabus-lesson-${lesson.id}`}
                  onClick={() => {
                    setActiveLessonId(lesson.id);
                    setLessonSummaryDraft(lesson.key_summary_md || '');
                  }}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    padding: '8px',
                    backgroundColor: FUI_TOKENS.bgCarbon,
                    border: `1px solid ${
                      activeLesson?.id === lesson.id
                        ? FUI_TOKENS.accentCyan
                        : FUI_TOKENS.borderHairline
                    }`,
                    fontFamily: FUI_TOKENS.fontMono,
                    fontSize: '12px',
                    cursor: 'pointer',
                    borderRadius: '0px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <FuiBadge
                      tone={
                        lesson.status === 'completed' || lesson.status === 'distilled'
                          ? 'phosphor'
                          : lesson.status === 'in_progress'
                            ? 'cyan'
                            : 'muted'
                      }
                    >
                      {lesson.status.toUpperCase()}
                    </FuiBadge>
                    <span style={{ color: FUI_TOKENS.inkStark, fontWeight: 600 }}>
                      {lesson.title}
                    </span>
                    <span style={{ color: FUI_TOKENS.inkMuted }}>
                      ({lesson.duration_minutes}m)
                    </span>
                    {lesson.vault_note_path && (
                      <FuiBadge tone="orange">VAULT: {lesson.vault_note_path}</FuiBadge>
                    )}
                  </div>

                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      data-testid={`lesson-status-btn-${lesson.id}`}
                      onClick={async () => {
                        try {
                          await patchLessonStatusMutation.mutateAsync({
                            lessonId: lesson.id,
                            status: nextSt,
                          });
                        } catch {
                          // Ignore error
                        }
                      }}
                      style={{
                        fontFamily: FUI_TOKENS.fontMono,
                        fontSize: '12px',
                        padding: '4px 8px',
                        backgroundColor: FUI_TOKENS.bgPanel,
                        color: FUI_TOKENS.accentPhosphor,
                        border: `1px solid ${FUI_TOKENS.borderHairline}`,
                        cursor: 'pointer',
                        borderRadius: '0px',
                      }}
                    >
                      -&gt; {nextSt.toUpperCase()}
                    </button>
                    <button
                      type="button"
                      data-testid={`lesson-timer-btn-${lesson.id}`}
                      onClick={() => handleStartStudyTimer(selectedSyllabus.id, lesson.id)}
                      style={{
                        fontFamily: FUI_TOKENS.fontMono,
                        fontSize: '12px',
                        padding: '4px 8px',
                        backgroundColor: FUI_TOKENS.bgPanel,
                        color: FUI_TOKENS.accentCyan,
                        border: `1px solid ${FUI_TOKENS.borderHairline}`,
                        cursor: 'pointer',
                        borderRadius: '0px',
                      }}
                    >
                      STUDY TIMER
                    </button>
                    <button
                      type="button"
                      data-testid={`lesson-quiz-btn-${lesson.id}`}
                      onClick={() =>
                        handleQuizInHermes(selectedSyllabus.id, lesson.id, mod.id)
                      }
                      style={{
                        fontFamily: FUI_TOKENS.fontMono,
                        fontSize: '12px',
                        padding: '4px 8px',
                        backgroundColor: FUI_TOKENS.bgPanel,
                        color: FUI_TOKENS.accentOrange,
                        border: `1px solid ${FUI_TOKENS.borderHairline}`,
                        cursor: 'pointer',
                        borderRadius: '0px',
                      }}
                    >
                      QUIZ
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ))
      )}
    </div>
  );
}
