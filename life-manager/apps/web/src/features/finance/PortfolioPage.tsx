import React, { useCallback } from 'react';
import { FUI_TOKENS } from '@hermes/ui';
import { ChartCredit } from './components/TradingChart';
import { FinanceEmptyState } from './components/FinanceEmptyState';
import { usePortfolioData } from './hooks/usePortfolioData';
import { AllocationDriftSection } from './sections/portfolio/AllocationDriftSection';
import { BenchmarkSection } from './sections/portfolio/BenchmarkSection';
import { PortfolioCandlesSection } from './sections/portfolio/PortfolioCandlesSection';
import { PortfolioHeader } from './sections/portfolio/PortfolioHeader';
import { PositionsTableSection } from './sections/portfolio/PositionsTableSection';
import { TransactionsSection } from './sections/portfolio/TransactionsSection';

export interface PortfolioPageProps {
  /** The router's navigate (falls back to a history push + popstate the router listens to). */
  onNavigate?: (to: string) => void;
}

/**
 * Portfolio view (`/finance/portfolio`): value candles with the invested line, TWR vs benchmarks,
 * positions P&L, allocation drift and the transactions ledger with B3 / template imports. Layout
 * only: state and queries live in `usePortfolioData`.
 */
export function PortfolioPage({ onNavigate }: PortfolioPageProps) {
  const portfolio = usePortfolioData();

  const openStockCycle = useCallback(
    (symbol: string) => {
      const to = `/finance/stock-cycle?symbol=${encodeURIComponent(symbol)}`;
      if (onNavigate) {
        onNavigate(to);
        return;
      }
      if (typeof window !== 'undefined') {
        window.history.pushState(null, '', to);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    },
    [onNavigate],
  );

  return (
    <div
      data-testid="portfolio-page"
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '16px',
        backgroundColor: FUI_TOKENS.bgCarbon,
        color: FUI_TOKENS.inkStark,
        fontFamily: FUI_TOKENS.fontMono,
        borderRadius: '0px',
        maxWidth: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        overflowX: 'hidden',
      }}
    >
      <PortfolioHeader {...portfolio} />

      {portfolio.isEmpty ? (
        <FinanceEmptyState context="portfolio" assets={portfolio.assets} />
      ) : (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 480px), 1fr))',
              gap: '16px',
              minWidth: 0,
              borderRadius: '0px',
            }}
          >
            <PortfolioCandlesSection {...portfolio} />
            <BenchmarkSection {...portfolio} />
          </div>
          <PositionsTableSection {...portfolio} onOpenStockCycle={openStockCycle} />
          <AllocationDriftSection {...portfolio} />
          <TransactionsSection {...portfolio} />
        </>
      )}

      <ChartCredit />
    </div>
  );
}

export const PortfolioView = PortfolioPage;
export default PortfolioPage;
