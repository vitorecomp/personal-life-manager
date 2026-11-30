import React from 'react';
import { FuiBadge, FuiBatteryCapsule, FuiButton, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import {
  clampPercentage,
  COURSE_PROVIDER_LABELS,
  COURSE_STATUS_LABELS,
  safeFiniteNumber,
} from '../api';
import type { CoursesData } from '../hooks/useCoursesData';

export interface CourseCatalogSectionProps {
  data: CoursesData;
}

/** Course catalog cards with the REF-10 segmented battery capsule, play trigger and quick actions. */
export function CourseCatalogSection({ data }: CourseCatalogSectionProps) {
  const {
    setUserSelectedCourseId,
    filteredCourses,
    selectedCourseId,
    deleteCourseMutation,
    handleStartStudyTimer,
    handleSpawnLabTodo,
    handleQuizInHermes,
    handleSyncYoutubeCourse,
  } = data;

  return (
    <FuiPanel
      surface="carbon"
      headerTitle={`COURSE CATALOG // ${filteredCourses.length} TRACKED COURSES`}
      headerProps={{
        title: `COURSE CATALOG // ${filteredCourses.length} TRACKED COURSES`,
        code: 'CATALOG',
        accent: 'orange',
      }}
    >
      {filteredCourses.length === 0 ? (
        <div
          data-testid="courses-empty-state"
          style={{
            padding: '16px',
            backgroundColor: FUI_TOKENS.bgPanel,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            color: FUI_TOKENS.inkMuted,
            borderRadius: '0px',
          }}
        >
          NO COURSES IN CATALOG // CLICK &quot;+ NEW COURSE&quot; OR &quot;IMPORT YOUTUBE PLAYLIST&quot; TO INITIALIZE SYLLABUS TRACKING.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
          {filteredCourses.map((course, idx) => {
            const safePct = clampPercentage(course.progress_pct_num, 0);
            const isSelected = selectedCourseId === course.id;
            const studyHours = Math.max(
              0,
              Math.round((safeFiniteNumber(course.logged_study_seconds, 0) / 3600) * 10) / 10,
            );

            return (
              <div
                key={course.id || idx}
                data-testid={`course-card-${course.id}`}
                onClick={() => setUserSelectedCourseId(course.id)}
                style={{
                  backgroundColor: FUI_TOKENS.bgPanel,
                  border: `1px solid ${
                    isSelected ? FUI_TOKENS.accentCyan : FUI_TOKENS.borderHairline
                  }`,
                  padding: '12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                  cursor: 'pointer',
                  borderRadius: '0px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <FuiBadge tone="cyan">CRS.0{idx + 1}</FuiBadge>
                    <FuiBadge tone="orange">
                      {COURSE_PROVIDER_LABELS[course.provider]}
                    </FuiBadge>
                    <FuiBadge
                      tone={
                        course.status === 'completed'
                          ? 'phosphor'
                          : course.status === 'active'
                            ? 'cyan'
                            : 'muted'
                      }
                    >
                      {COURSE_STATUS_LABELS[course.status]}
                    </FuiBadge>
                    {course.instructor && (
                      <span
                        style={{
                          fontFamily: FUI_TOKENS.fontMono,
                          fontSize: '12px',
                          color: FUI_TOKENS.inkMuted,
                        }}
                      >
                        INSTRUCTOR: {course.instructor}
                      </span>
                    )}
                    {course.rating && (
                      <span
                        style={{
                          fontFamily: FUI_TOKENS.fontMono,
                          fontSize: '12px',
                          color: FUI_TOKENS.accentAmber,
                        }}
                      >
                        RATING: {course.rating}/5
                      </span>
                    )}
                  </div>

                  <div
                    style={{
                      fontFamily: FUI_TOKENS.fontSans,
                      fontSize: '15px',
                      fontWeight: 700,
                      color: FUI_TOKENS.inkStark,
                    }}
                  >
                    {course.title}
                  </div>

                  <div
                    style={{
                      fontFamily: FUI_TOKENS.fontMono,
                      fontSize: '12px',
                      color: FUI_TOKENS.inkMuted,
                    }}
                  >
                    {course.completed_items}/{course.total_items} LESSONS COMPLETED · STUDY TIME: {studyHours}H · EST: {course.estimated_total_minutes}M
                  </div>
                </div>

                {/* Right Slot: REF-10 Segmented Battery Capsule + Play Trigger + Quick Actions */}
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <FuiBadge tone={safePct >= 100 ? 'phosphor' : 'cyan'}>{safePct}%</FuiBadge>
                  <FuiBatteryCapsule
                    progressPct={safePct}
                    segments={10}
                    playAriaLabel={`Start study timer for ${course.title}`}
                    onTriggerPlay={() => handleStartStudyTimer(course.id)}
                  />
                  <FuiButton
                    size="sm"
                    variant="secondary"
                    data-testid={`course-quiz-btn-${course.id}`}
                    onClick={() => handleQuizInHermes(course.id)}
                  >
                    Quiz Me in Hermes
                  </FuiButton>
                  <FuiButton
                    size="sm"
                    variant="ghost"
                    data-testid={`course-spawn-todo-btn-${course.id}`}
                    onClick={() => handleSpawnLabTodo(course)}
                  >
                    SPAWN LAB TODO
                  </FuiButton>
                  {course.youtube_playlist_id && (
                    <FuiButton
                      size="sm"
                      variant="ghost"
                      data-testid={`course-youtube-sync-btn-${course.id}`}
                      onClick={() => handleSyncYoutubeCourse(course.id)}
                    >
                      SYNC YOUTUBE
                    </FuiButton>
                  )}
                  <FuiButton
                    size="sm"
                    variant="danger"
                    data-testid={`course-delete-btn-${course.id}`}
                    onClick={async () => {
                      try {
                        await deleteCourseMutation.mutateAsync(course.id);
                      } catch {
                        // Ignore error
                      }
                    }}
                  >
                    DEL
                  </FuiButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </FuiPanel>
  );
}
