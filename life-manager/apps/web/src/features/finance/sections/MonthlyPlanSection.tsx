import { FUI_TOKENS, PairedHatchBarChart, PrivacyValue } from '@hermes/ui';
import { formatBrlCents } from '../../../shared/format';
import { safeFiniteNumber } from '../api';
import { BUTTON_STYLE, INPUT_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type MonthlyPlanSectionProps = Pick<
  FinanceData,
  | 'barRange'
  | 'setBarRange'
  | 'barMode'
  | 'setBarMode'
  | 'planMonth'
  | 'setPlanMonth'
  | 'planSalaryCents'
  | 'setPlanSalaryCents'
  | 'planPlannedSpendCents'
  | 'setPlanPlannedSpendCents'
  | 'planActualSpendCents'
  | 'setPlanActualSpendCents'
  | 'planPlannedInvestCents'
  | 'setPlanPlannedInvestCents'
  | 'planActualInvestedCents'
  | 'setPlanActualInvestedCents'
  | 'snapshots'
  | 'monthlyBarData'
  | 'latestMonthlyPlan'
  | 'handleSaveMonthlyPlan'
  | 'handleCaptureSnapshot'
>;

/** Paired spend/invest bar chart, snapshot capture and the single macro YYYY-MM planner. */
export function MonthlyPlanSection({
  barRange,
  setBarRange,
  barMode,
  setBarMode,
  planMonth,
  setPlanMonth,
  planSalaryCents,
  setPlanSalaryCents,
  planPlannedSpendCents,
  setPlanPlannedSpendCents,
  planActualSpendCents,
  setPlanActualSpendCents,
  planPlannedInvestCents,
  setPlanPlannedInvestCents,
  planActualInvestedCents,
  setPlanActualInvestedCents,
  snapshots,
  monthlyBarData,
  latestMonthlyPlan,
  handleSaveMonthlyPlan,
  handleCaptureSnapshot,
}: MonthlyPlanSectionProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderRadius: '0px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '0px' }}>
        <div style={{ display: 'flex', gap: '6px', borderRadius: '0px' }}>
          <button
            type="button"
            onClick={() => setBarMode('spend')}
            style={{
              ...BUTTON_STYLE,
              padding: '4px 8px',
              backgroundColor: barMode === 'spend' ? FUI_TOKENS.inkStark : FUI_TOKENS.bgCarbon,
              color: barMode === 'spend' ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
            }}
          >
            MACRO SPEND
          </button>
          <button
            type="button"
            onClick={() => setBarMode('investment')}
            style={{
              ...BUTTON_STYLE,
              padding: '4px 8px',
              backgroundColor: barMode === 'investment' ? FUI_TOKENS.inkStark : FUI_TOKENS.bgCarbon,
              color: barMode === 'investment' ? FUI_TOKENS.bgCarbon : FUI_TOKENS.inkStark,
            }}
          >
            INVESTED
          </button>
        </div>

        <button
          type="button"
          data-testid="capture-snapshot-btn"
          onClick={() => void handleCaptureSnapshot()}
          style={BUTTON_STYLE}
        >
          + CAPTURE SNAPSHOT ({snapshots.length})
        </button>
      </div>

      <PairedHatchBarChart
        data={monthlyBarData}
        range={barRange}
        onRangeChange={setBarRange}
        mode={barMode}
      />

      {/* Single Macro YYYY-MM Salary vs Planned/Actual Spend Sheet */}
      <form
        data-testid="monthly-plan-form"
        onSubmit={(e) => void handleSaveMonthlyPlan(e)}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '10px',
          backgroundColor: FUI_TOKENS.bgPanel,
          border: `1px solid ${FUI_TOKENS.borderHairline}`,
          fontSize: '12px',
          borderRadius: '0px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '0px' }}>
          <strong>SINGLE MACRO MONTHLY PLANNER (YYYY-MM)</strong>
          {latestMonthlyPlan && (
            <span>
              SURPLUS:{' '}
              <PrivacyValue
                kind="currency"
                currency="BRL"
                value={formatBrlCents(latestMonthlyPlan.investable_surplus_cents)}
              />{' '}
              // SAVINGS:{' '}
              <PrivacyValue
                kind="percent"
                value={`${safeFiniteNumber(latestMonthlyPlan.savings_rate_pct, 0).toFixed(1)}%`}
              />
            </span>
          )}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
            gap: '8px',
            borderRadius: '0px',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>MONTH (YYYY-MM)</span>
            <input
              type="text"
              data-testid="plan-month-input"
              value={planMonth}
              onChange={(e) => setPlanMonth(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>SALARY INCOME (CENTS)</span>
            <input
              type="number"
              data-testid="plan-salary-input"
              value={planSalaryCents}
              onChange={(e) => setPlanSalaryCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>PLANNED SPEND (CENTS)</span>
            <input
              type="number"
              data-testid="plan-planned-spend-input"
              value={planPlannedSpendCents}
              onChange={(e) => setPlanPlannedSpendCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>ACTUAL SPEND (CENTS)</span>
            <input
              type="number"
              data-testid="plan-actual-spend-input"
              value={planActualSpendCents}
              onChange={(e) => setPlanActualSpendCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>PLANNED INVEST (CENTS)</span>
            <input
              type="number"
              data-testid="plan-planned-invest-input"
              value={planPlannedInvestCents}
              onChange={(e) => setPlanPlannedInvestCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
            <span>ACTUAL INVESTED (CENTS)</span>
            <input
              type="number"
              data-testid="plan-actual-invest-input"
              value={planActualInvestedCents}
              onChange={(e) => setPlanActualInvestedCents(e.target.value)}
              style={INPUT_STYLE}
            />
          </label>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', borderRadius: '0px' }}>
          <button type="submit" data-testid="save-monthly-plan-btn" style={PRIMARY_BUTTON_STYLE}>
            SAVE MACRO MONTHLY PLAN
          </button>
        </div>
      </form>
    </div>
  );
}
