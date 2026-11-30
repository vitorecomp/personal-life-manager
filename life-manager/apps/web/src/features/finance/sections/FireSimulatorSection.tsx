import { FUI_TOKENS, HatchedDonutGauge, PrivacyValue } from '@hermes/ui';
import { formatBrlCents } from '../../../shared/format';
import { safeFiniteNumber, safeIntCents } from '../api';
import { BUTTON_STYLE, PRIMARY_BUTTON_STYLE } from '../financeStyles';
import type { FinanceData } from '../hooks/useFinanceData';

type FireSimulatorSectionProps = Pick<
  FinanceData,
  | 'simMonthlySpendCents'
  | 'setSimMonthlySpendCents'
  | 'simMonthlyContribCents'
  | 'setSimMonthlyContribCents'
  | 'simRealReturnPct'
  | 'setSimRealReturnPct'
  | 'simSwrPct'
  | 'setSimSwrPct'
  | 'fiProgressPct'
  | 'passiveCoveragePct'
  | 'coastFireBrlCents'
  | 'durationLabel'
  | 'handleRunSimulation'
  | 'handleSaveRetirementConfig'
>;

/** FIRE gauge and the stateless what-if simulator / retirement config. */
export function FireSimulatorSection({
  simMonthlySpendCents,
  setSimMonthlySpendCents,
  simMonthlyContribCents,
  setSimMonthlyContribCents,
  simRealReturnPct,
  setSimRealReturnPct,
  simSwrPct,
  setSimSwrPct,
  fiProgressPct,
  passiveCoveragePct,
  coastFireBrlCents,
  durationLabel,
  handleRunSimulation,
  handleSaveRetirementConfig,
}: FireSimulatorSectionProps) {
  return (
    <div
      data-testid="fire-simulator-panel"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '12px',
        backgroundColor: FUI_TOKENS.bgPanel,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        borderRadius: '0px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderRadius: '0px' }}>
        <strong style={{ fontSize: '12px' }}>FIRE &amp; RETIREMENT ENGINE (SWR TARGET)</strong>
        <span style={{ fontSize: '12px', color: FUI_TOKENS.accentOrange, fontVariantNumeric: 'tabular-nums' }}>
          COAST FIRE:{' '}
          <PrivacyValue
            kind="currency"
            currency="BRL"
            value={formatBrlCents(coastFireBrlCents)}
          />
        </span>
      </div>

      <div data-fui-ring="true" style={{ display: 'flex', justifyContent: 'center' }}>
        <HatchedDonutGauge
          solidPct={fiProgressPct}
          hatchedPct={passiveCoveragePct}
          centerLabel={`${fiProgressPct.toFixed(1)}%`}
          durationLabel={durationLabel}
        />
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '8px',
          fontSize: '12px',
          borderRadius: '0px',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
          <span>
            RETIREMENT SPEND:{' '}
            <PrivacyValue kind="currency" currency="BRL" value={formatBrlCents(simMonthlySpendCents)} />
          </span>
          <input
            type="range"
            min={200000}
            max={5000000}
            step={50000}
            data-testid="fire-spend-slider"
            value={simMonthlySpendCents}
            onChange={(e) => setSimMonthlySpendCents(safeIntCents(e.target.value, 1000000))}
            style={{ borderRadius: '0px', fontSize: '12px' }}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
          <span>
            MONTHLY CONTRIBUTION:{' '}
            <PrivacyValue kind="currency" currency="BRL" value={formatBrlCents(simMonthlyContribCents)} />
          </span>
          <input
            type="range"
            min={0}
            max={5000000}
            step={50000}
            data-testid="fire-contrib-slider"
            value={simMonthlyContribCents}
            onChange={(e) => setSimMonthlyContribCents(safeIntCents(e.target.value, 1000000))}
            style={{ borderRadius: '0px', fontSize: '12px' }}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
          <span>
            REAL RETURN: <PrivacyValue kind="percent" value={`${simRealReturnPct.toFixed(1)}%`} />
          </span>
          <input
            type="range"
            min={0}
            max={15}
            step={0.5}
            data-testid="fire-return-slider"
            value={simRealReturnPct}
            onChange={(e) => setSimRealReturnPct(safeFiniteNumber(e.target.value, 6.5))}
            style={{ borderRadius: '0px', fontSize: '12px' }}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderRadius: '0px' }}>
          <span>
            SWR RATE: <PrivacyValue kind="percent" value={`${simSwrPct.toFixed(1)}%`} />
          </span>
          <input
            type="range"
            min={2}
            max={8}
            step={0.25}
            data-testid="fire-swr-slider"
            value={simSwrPct}
            onChange={(e) => setSimSwrPct(safeFiniteNumber(e.target.value, 4.0))}
            style={{ borderRadius: '0px', fontSize: '12px' }}
          />
        </label>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', borderRadius: '0px' }}>
        <button
          type="button"
          data-testid="simulate-fire-btn"
          onClick={() => void handleRunSimulation()}
          style={PRIMARY_BUTTON_STYLE}
        >
          ▶ SIMULATE WHAT-IF
        </button>
        <button
          type="button"
          data-testid="save-fire-config-btn"
          onClick={() => void handleSaveRetirementConfig()}
          style={BUTTON_STYLE}
        >
          SAVE RETIREMENT CONFIG
        </button>
      </div>
    </div>
  );
}
