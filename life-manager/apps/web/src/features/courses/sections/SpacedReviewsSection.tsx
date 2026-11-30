import React from 'react';
import { FuiBadge, FuiButton, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { CoursesData } from '../hooks/useCoursesData';

export interface SpacedReviewsSectionProps {
  data: CoursesData;
}

/** 7d / 30d / 90d spaced review prompts queue. */
export function SpacedReviewsSection({ data }: SpacedReviewsSectionProps) {
  const { dueReviews, handleReviewAction } = data;

  return (
    <FuiPanel
      surface="carbon"
      data-testid="spaced-reviews-panel"
      headerTitle={`7D / 30D / 90D SPACED REVIEW PROMPTS // ${dueReviews.length} DUE FOR RECALL`}
      headerProps={{
        title: `7D / 30D / 90D SPACED REVIEW PROMPTS // ${dueReviews.length} DUE FOR RECALL`,
        code: 'SPACED_REVIEW',
        accent: 'amber',
      }}
    >
      {dueReviews.length === 0 ? (
        <div
          data-testid="spaced-reviews-empty"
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
          NO SPACED REVIEWS DUE // All 7d / 30d / 90d distilled course lessons are up to date.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', borderRadius: '0px' }}>
          {dueReviews.map((item) => (
            <div
              key={item.lesson.id}
              data-testid={`spaced-review-item-${item.lesson.id}`}
              style={{
                padding: '10px',
                backgroundColor: FUI_TOKENS.bgPanel,
                border: `1px solid ${FUI_TOKENS.borderHairline}`,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '10px',
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                borderRadius: '0px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <FuiBadge tone="amber">INTERVAL // {item.interval_label}</FuiBadge>
                <FuiBadge tone="cyan">{item.course_title}</FuiBadge>
                <span style={{ color: FUI_TOKENS.inkStark, fontWeight: 700 }}>
                  {item.lesson.title}
                </span>
                {item.lesson.next_review_date && (
                  <span style={{ color: FUI_TOKENS.inkMuted }}>
                    DUE: {item.lesson.next_review_date}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <FuiButton
                  size="sm"
                  variant="primary"
                  data-testid={`review-complete-btn-${item.lesson.id}`}
                  onClick={() => handleReviewAction(item.lesson.id, 'complete')}
                >
                  COMPLETE REVIEW
                </FuiButton>
                <FuiButton
                  size="sm"
                  variant="secondary"
                  data-testid={`review-snooze-btn-${item.lesson.id}`}
                  onClick={() => handleReviewAction(item.lesson.id, 'snooze', 3)}
                >
                  SNOOZE 3D
                </FuiButton>
                <FuiButton
                  size="sm"
                  variant="ghost"
                  data-testid={`review-again-btn-${item.lesson.id}`}
                  onClick={() => handleReviewAction(item.lesson.id, 'again')}
                >
                  AGAIN (7D)
                </FuiButton>
              </div>
            </div>
          ))}
        </div>
      )}
    </FuiPanel>
  );
}
