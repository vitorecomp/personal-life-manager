import { FuiBadge, FuiButton, FuiPanel, FUI_TOKENS } from '@hermes/ui';
import type { GoalsData } from '../hooks/useGoalsData';

export interface GoalsCommandHeaderProps {
  data: GoalsData;
}

/** Cycle switcher, view-mode tabs, primary actions, cycle vision strip and banners. */
export function GoalsCommandHeader({ data }: GoalsCommandHeaderProps) {
  const {
    selectedYear,
    setSelectedYear,
    viewMode,
    setViewMode,
    selectedGoalId,
    setSelectedGoalId,
    statusMessage,
    setStatusMessage,
    errorMessage,
    setErrorMessage,
    setNewGoalModalOpen,
    setCheckinGoalId,
    activeCycle,
    goals,
    activeGoalsCount,
    focusCapLimit,
    focusCapExceeded,
    handleOpenCycleEditor,
    cycleYears,
  } = data;

  return (
    <FuiPanel
      surface="carbon"
      headerTitle={`YEARLY GOALS & QUARTERLY OKRS // CYCLE ${selectedYear} (${activeCycle.theme.toUpperCase()})`}
      headerProps={{
        title: `YEARLY GOALS & QUARTERLY OKRS // CYCLE ${selectedYear} (${activeCycle.theme.toUpperCase()})`,
        code: 'MOD_09',
        accent: 'orange',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          borderRadius: '0px',
        }}
      >
        {/* Cycle Switcher + View Mode Tabs + Action Controls */}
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
          {/* Annual Cycle Buttons (2026 / 2027) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                color: FUI_TOKENS.inkMuted,
              }}
            >
              ANNUAL CYCLE:
            </span>
            {cycleYears.map((yr) => {
              const isSelected = yr === selectedYear;
              return (
                <button
                  key={yr}
                  type="button"
                  data-testid={`cycle-btn-${yr}`}
                  onClick={() => {
                    setSelectedYear(yr);
                    setSelectedGoalId(null);
                    setStatusMessage(null);
                    setErrorMessage(null);
                  }}
                  style={{
                    fontFamily: FUI_TOKENS.fontMono,
                    fontSize: '12px',
                    fontWeight: 700,
                    padding: '6px 12px',
                    backgroundColor: isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.bgPanel,
                    color: isSelected ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
                    border: `1px solid ${isSelected ? FUI_TOKENS.accentOrange : FUI_TOKENS.borderHairline}`,
                    cursor: 'pointer',
                    borderRadius: '0px',
                  }}
                >
                  CYCLE {yr}
                </button>
              );
            })}
            <FuiButton
              size="sm"
              variant="ghost"
              data-testid="edit-cycle-btn"
              onClick={handleOpenCycleEditor}
            >
              EDIT CYCLE VISION
            </FuiButton>
          </div>

          {/* View Mode Switcher */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="view-mode-all"
              onClick={() => setViewMode('all')}
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                padding: '6px 10px',
                backgroundColor: viewMode === 'all' ? '#1A242F' : FUI_TOKENS.bgPanel,
                color: viewMode === 'all' ? FUI_TOKENS.accentCyan : FUI_TOKENS.inkStark,
                border: `1px solid ${viewMode === 'all' ? FUI_TOKENS.accentCyan : FUI_TOKENS.borderHairline}`,
                cursor: 'pointer',
                borderRadius: '0px',
              }}
            >
              ALL // SCHEMATIC + OKRS
            </button>
            <button
              type="button"
              data-testid="view-mode-blueprint"
              onClick={() => setViewMode('blueprint')}
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                padding: '6px 10px',
                backgroundColor: viewMode === 'blueprint' ? '#1A242F' : FUI_TOKENS.bgPanel,
                color: viewMode === 'blueprint' ? FUI_TOKENS.accentCyan : FUI_TOKENS.inkStark,
                border: `1px solid ${viewMode === 'blueprint' ? FUI_TOKENS.accentCyan : FUI_TOKENS.borderHairline}`,
                cursor: 'pointer',
                borderRadius: '0px',
              }}
            >
              BLUEPRINT SCHEMATIC MAP
            </button>
            <button
              type="button"
              data-testid="view-mode-okr"
              onClick={() => setViewMode('okr')}
              style={{
                fontFamily: FUI_TOKENS.fontMono,
                fontSize: '12px',
                padding: '6px 10px',
                backgroundColor: viewMode === 'okr' ? '#1A242F' : FUI_TOKENS.bgPanel,
                color: viewMode === 'okr' ? FUI_TOKENS.accentCyan : FUI_TOKENS.inkStark,
                border: `1px solid ${viewMode === 'okr' ? FUI_TOKENS.accentCyan : FUI_TOKENS.borderHairline}`,
                cursor: 'pointer',
                borderRadius: '0px',
              }}
            >
              Q1–Q4 OKR MATRIX
            </button>
          </div>

          {/* Primary CTA Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <FuiButton
              size="sm"
              variant="secondary"
              data-testid="global-checkin-btn"
              onClick={() => {
                const target = selectedGoalId ?? goals[0]?.id ?? null;
                setCheckinGoalId(target);
              }}
            >
              CHECK-IN / LOG PROGRESS
            </FuiButton>
            <FuiButton
              size="sm"
              variant="primary"
              data-testid="new-goal-btn"
              onClick={() => {
                setErrorMessage(null);
                setNewGoalModalOpen(true);
              }}
            >
              + NEW GOAL
            </FuiButton>
          </div>
        </div>

        {/* Cycle Theme, Vision & Anti-Goals Summary Strip */}
        <div
          data-testid="cycle-vision-strip"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '10px',
            padding: '10px',
            backgroundColor: FUI_TOKENS.bgPanel,
            border: `1px solid ${FUI_TOKENS.borderHairline}`,
            fontFamily: FUI_TOKENS.fontMono,
            fontSize: '12px',
            borderRadius: '0px',
          }}
        >
          <div>
            <div style={{ color: FUI_TOKENS.accentOrange, fontWeight: 700 }}>
              ANNUAL THEME ({activeCycle.year}) // {activeCycle.status.toUpperCase()}
            </div>
            <div style={{ color: FUI_TOKENS.inkStark, marginTop: '2px' }}>
              {activeCycle.theme}
            </div>
          </div>
          <div>
            <div style={{ color: FUI_TOKENS.accentCyan, fontWeight: 700 }}>
              STRATEGIC VISION // NORTH STAR
            </div>
            <div style={{ color: FUI_TOKENS.inkProse, marginTop: '2px' }}>
              {activeCycle.vision_md}
            </div>
          </div>
          <div>
            <div style={{ color: FUI_TOKENS.accentAmber, fontWeight: 700 }}>
              ANTI-GOALS & FOCUS GUARDRAILS
            </div>
            <div style={{ color: FUI_TOKENS.inkProse, marginTop: '2px' }}>
              {activeCycle.anti_goals_md} (ACTIVE CAP: {activeGoalsCount}/{focusCapLimit})
            </div>
          </div>
        </div>

        {/* Non-Blocking Focus Cap Warning Banner */}
        {focusCapExceeded && (
          <div
            role="alert"
            data-testid="focus-cap-warning-banner"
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
              FOCUS CAP WARNING // Active goals ({activeGoalsCount}) exceed cycle {selectedYear} focus cap limit ({focusCapLimit}) — non-blocking guardrail active.
            </span>
            <FuiBadge tone="amber">FOCUS CAP LIMIT EXCEEDED</FuiBadge>
          </div>
        )}

        {statusMessage && (
          <div
            data-testid="goals-status-banner"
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
            data-testid="goals-error-banner"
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
