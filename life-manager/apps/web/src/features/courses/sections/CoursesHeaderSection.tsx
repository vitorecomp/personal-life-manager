import React from 'react';
import { FuiBadge, FuiBatteryCapsule, FuiButton, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { CoursesData } from '../hooks/useCoursesData';

export interface CoursesHeaderSectionProps {
  data: CoursesData;
}

/** Command header: status filter pills, WIP telemetry, primary actions and status banners. */
export function CoursesHeaderSection({ data }: CoursesHeaderSectionProps) {
  const {
    statusFilter,
    setStatusFilter,
    statusMessage,
    errorMessage,
    setErrorMessage,
    setCreateModalOpen,
    setYoutubeModalOpen,
    courses,
    selectedCourseId,
    activeCoursesCount,
    isWipExceeded,
    handleStartStudyTimer,
    overallProgressPct,
  } = data;

  return (
    <FuiPanel
      surface="carbon"
      headerTitle="COURSE TRACKER // SYLLABUS, READ-ONLY YOUTUBE AI & 7D/30D/90D SPACED REVIEWS"
      headerProps={{
        title: 'COURSE TRACKER // SYLLABUS, READ-ONLY YOUTUBE AI & 7D/30D/90D SPACED REVIEWS',
        code: 'MOD_10',
        accent: 'cyan',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', borderRadius: '0px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
            borderRadius: '0px',
          }}
        >
          {/* Status Filter Pills */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {(['ALL', 'active', 'capstone', 'wishlist', 'completed'] as string[]).map(
              (statusKey) => {
                const isActive = statusFilter === statusKey;
                return (
                  <button
                    key={statusKey}
                    type="button"
                    onClick={() => setStatusFilter(statusKey)}
                    style={{
                      fontFamily: FUI_TOKENS.fontMono,
                      fontSize: '12px',
                      fontWeight: 700,
                      padding: '6px 10px',
                      backgroundColor: isActive ? FUI_TOKENS.accentCyan : FUI_TOKENS.bgPanel,
                      color: isActive ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                      border: `1px solid ${isActive ? FUI_TOKENS.accentCyan : FUI_TOKENS.borderHairline}`,
                      cursor: 'pointer',
                      borderRadius: '0px',
                    }}
                  >
                    {statusKey.toUpperCase()}
                  </button>
                );
              },
            )}
          </div>

          {/* Catalog Summary Battery Capsule & Primary Actions */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <FuiBadge tone={isWipExceeded ? 'amber' : 'phosphor'}>
              ACTIVE WIP: {activeCoursesCount} / 2 RECOMMENDED
            </FuiBadge>
            {courses.length === 0 && (
              <FuiBatteryCapsule
                progressPct={overallProgressPct}
                segments={10}
                playAriaLabel="Start study focus timer"
                onTriggerPlay={() => {
                  if (selectedCourseId) {
                    handleStartStudyTimer(selectedCourseId);
                  }
                }}
              />
            )}
            <FuiButton
              size="sm"
              variant="secondary"
              data-testid="youtube-import-btn"
              onClick={() => {
                setErrorMessage(null);
                setYoutubeModalOpen(true);
              }}
            >
              IMPORT YOUTUBE PLAYLIST
            </FuiButton>
            <FuiButton
              size="sm"
              variant="primary"
              data-testid="new-course-btn"
              onClick={() => {
                setErrorMessage(null);
                setCreateModalOpen(true);
              }}
            >
              + NEW COURSE
            </FuiButton>
          </div>
        </div>

        {/* Non-Blocking WIP Limit Warning Banner */}
        {isWipExceeded && (
          <div
            role="alert"
            data-testid="courses-wip-warning-banner"
            style={{
              padding: '10px 12px',
              backgroundColor: '#261409',
              border: `1px solid ${FUI_TOKENS.accentAmber}`,
              color: FUI_TOKENS.accentAmber,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              borderRadius: '0px',
            }}
          >
            <span>
              WIP LIMIT WARNING // Active courses ({activeCoursesCount}) exceed recommended WIP limit (2) — non-blocking guardrail active.
            </span>
            <FuiBadge tone="amber">WIP GUARDRAIL ACTIVE</FuiBadge>
          </div>
        )}

        {statusMessage && (
          <div
            data-testid="courses-status-banner"
            style={{
              padding: '8px 10px',
              backgroundColor: '#0E1F14',
              border: `1px solid ${FUI_TOKENS.accentPhosphor}`,
              color: FUI_TOKENS.accentPhosphor,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            {statusMessage}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="courses-error-banner"
            style={{
              padding: '8px 10px',
              backgroundColor: '#290E0B',
              border: `1px solid ${FUI_TOKENS.accentVermilion}`,
              color: FUI_TOKENS.accentVermilion,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            {errorMessage}
          </div>
        )}
      </div>
    </FuiPanel>
  );
}
