import { FuiPanel, FUI_TOKENS } from '@hermes/ui';
import { FinanceEmptyState } from './components/FinanceEmptyState';
import { useFinanceData } from './hooks/useFinanceData';
import { AllocationSection } from './sections/AllocationSection';
import { AssetFormSection } from './sections/AssetFormSection';
import { AssetThesisSection } from './sections/AssetThesisSection';
import { FinanceBanners } from './sections/FinanceBanners';
import { FinanceCommandBar } from './sections/FinanceCommandBar';
import { FinanceKpiStrip } from './sections/FinanceKpiStrip';
import { FireSimulatorSection } from './sections/FireSimulatorSection';
import { HoldingsTableSection } from './sections/HoldingsTableSection';
import { MonthlyPlanSection } from './sections/MonthlyPlanSection';
import { WatchlistTableSection } from './sections/WatchlistTableSection';

/**
 * Finance Operator (`/finance`, `/finance/retirement`): layout and wiring only. State, queries and
 * mutations live in `useFinanceData`; each panel is a component in `sections/`.
 */
export function FinancePage() {
  const finance = useFinanceData();

  return (
    <div
      data-testid="finance-page"
      style={{
        flex: 1,
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        borderRadius: '0px',
        maxWidth: '100%',
        boxSizing: 'border-box',
        overflowX: 'hidden',
      }}
    >
      <FuiPanel
        headerTitle="FINANCE OPERATOR // MULTI-MARKET PORTFOLIO & FIRE ENGINE (REF-07)"
        headerProps={{
          title: 'FINANCE OPERATOR // MULTI-MARKET PORTFOLIO & FIRE ENGINE (REF-07)',
          code: 'MOD_11',
          accent: 'orange',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', borderRadius: '0px' }}>
          {/* Command & Currency Bar */}
          <FinanceCommandBar {...finance} />

          {/* Alerts / Status Feedback */}
          <FinanceBanners {...finance} />

          {/* Top 5-Metric KPI Strip */}
          <FinanceKpiStrip {...finance} />

          {/* Collapsible Add / Edit Asset Form */}
          {finance.showAssetForm && <AssetFormSection {...finance} />}

          {/* No assets yet: import / add instead of empty tables (no sample data in the app) */}
          {finance.hasNoAssets ? (
            <FinanceEmptyState
              context="finance"
              assets={finance.assets}
              onAddAsset={() => {
                finance.setEditingAssetId(null);
                finance.setShowAssetForm(true);
              }}
            />
          ) : (
          /* Multi-Market Holdings (in_portfolio = true) & Watchlist (in_portfolio = false) Tables */
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: '16px',
              borderRadius: '0px',
            }}
          >
            {/* Active Holdings Table */}
            <HoldingsTableSection {...finance} />

            {/* Watchlist & Price Alerts Table */}
            <WatchlistTableSection {...finance} />
          </div>
          )}

          {/* 10x20 Waffle Grid + Drift Warning + HatchedDonutGauge + Smart Buy-Only Rebalancer */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: '16px',
              borderRadius: '0px',
            }}
          >
            <AllocationSection {...finance} />

            {/* FIRE Gauge & Stateless What-If Simulator */}
            <FireSimulatorSection {...finance} />
          </div>

          {/* PairedHatchBarChart + Single Macro YYYY-MM Monthly Plan Form & CandlestickChart + Thesis Drawer */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: '16px',
              borderRadius: '0px',
            }}
          >
            {/* Left Column: PairedHatchBarChart + Single Macro YYYY-MM Planner */}
            <MonthlyPlanSection {...finance} />

            {/* Right Column: CandlestickChart + Markdown Investment Thesis & Alerts Drawer */}
            <AssetThesisSection {...finance} />
          </div>
        </div>
      </FuiPanel>
    </div>
  );
}

export const FinanceView = FinancePage;
export default FinancePage;
