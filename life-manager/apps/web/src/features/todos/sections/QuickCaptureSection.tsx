import React from 'react';
import { FuiBadge, FuiButton, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { TodosData } from '../hooks/useTodosData';

export interface QuickCaptureSectionProps {
  data: TodosData;
}

/**
 * Inline NLP quick-capture bar (first `input[type="text"]` on /todos), search input, live token
 * preview and page error banner.
 */
export function QuickCaptureSection({ data }: QuickCaptureSectionProps) {
  const {
    quickCaptureText,
    setQuickCaptureText,
    handleQuickCaptureSubmit,
    searchQuery,
    setSearchQuery,
    liveQuickPreview,
    pageBannerError,
  } = data;

  return (
    <FuiPanel
      padding="md"
      headerProps={{
        title: 'INLINE NLP QUICK CAPTURE & TACTICAL FILTER',
        code: 'NLP_INGEST',
        accent: 'cyan',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          borderRadius: '0px',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 2fr) minmax(220px, 1fr)',
            gap: '10px',
            alignItems: 'center',
            borderRadius: '0px',
          }}
        >
          {/* First input[type="text"] on /todos: Inline NLP Quick-Capture */}
          <form
            onSubmit={handleQuickCaptureSubmit}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              minWidth: 0,
              borderRadius: '0px',
            }}
          >
            <input
              type="text"
              data-testid="todos-quick-capture-input"
              aria-label="Quick capture task with NLP tokens"
              placeholder="Quick capture task... (#tag @deep_work !high today 45m)"
              value={quickCaptureText}
              onChange={(e) => setQuickCaptureText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleQuickCaptureSubmit(e as unknown as React.FormEvent);
                }
              }}
              style={{
                flex: 1,
                minHeight: '34px',
                padding: '6px 10px',
                backgroundColor: FUI_TOKENS.bgCarbon,
                border: `1px solid ${FUI_TOKENS.accentOrange}`,
                color: FUI_TOKENS.inkStark,
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '13px',
                borderRadius: '0px',
              }}
            />
            <FuiButton
              data-testid="todos-quick-capture-submit"
              type="submit"
              variant="primary"
              size="md"
            >
              + CAPTURE
            </FuiButton>
          </form>

          {/* Search Input: MUST be input[type="search"] */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              minWidth: 0,
              borderRadius: '0px',
            }}
          >
            <input
              type="search"
              data-testid="todos-search-input"
              aria-label="Search or filter tasks"
              placeholder="Search or filter tasks..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{
                flex: 1,
                minHeight: '34px',
                padding: '6px 10px',
                backgroundColor: FUI_TOKENS.bgCarbon,
                border: `1px solid ${FUI_TOKENS.borderHairline}`,
                color: FUI_TOKENS.inkStark,
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '13px',
                borderRadius: '0px',
              }}
            />
            {searchQuery && (
              <FuiButton
                variant="ghost"
                size="sm"
                onClick={() => setSearchQuery('')}
              >
                CLEAR
              </FuiButton>
            )}
          </div>
        </div>

        {/* Live NLP Token Preview Strip */}
        {liveQuickPreview && (
          <div
            data-testid="todos-quick-capture-preview"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '6px',
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              borderRadius: '0px',
            }}
          >
            <FuiBadge tone="stark">
              TITLE: {liveQuickPreview.clean_title}
            </FuiBadge>
            {liveQuickPreview.tags.map((t) => (
              <FuiBadge key={t} tone="orange">
                #{t}
              </FuiBadge>
            ))}
            {liveQuickPreview.project_hint && (
              <FuiBadge tone="cyan">+{liveQuickPreview.project_hint}</FuiBadge>
            )}
            {liveQuickPreview.energy_level && (
              <FuiBadge tone="cyan">@{liveQuickPreview.energy_level}</FuiBadge>
            )}
            {liveQuickPreview.priority && (
              <FuiBadge tone="vermilion">!{liveQuickPreview.priority}</FuiBadge>
            )}
            {liveQuickPreview.scheduled_date && (
              <FuiBadge tone="phosphor">SCHED: {liveQuickPreview.scheduled_date}</FuiBadge>
            )}
            {liveQuickPreview.estimated_minutes && (
              <FuiBadge tone="amber">~{liveQuickPreview.estimated_minutes}M</FuiBadge>
            )}
          </div>
        )}

        {pageBannerError && (
          <div
            data-testid="todos-page-error-banner"
            role="alert"
            style={{
              padding: '8px 12px',
              backgroundColor: '#2A0D08',
              border: `1px solid ${FUI_TOKENS.accentVermilion}`,
              color: FUI_TOKENS.accentVermilion,
              fontFamily: FUI_TOKENS.fontMono,
              fontSize: '12px',
              fontWeight: 700,
              borderRadius: '0px',
            }}
          >
            {pageBannerError}
          </div>
        )}
      </div>
    </FuiPanel>
  );
}
