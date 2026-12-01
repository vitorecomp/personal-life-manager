/**
 * Query keys of the finance views. `shared/api/useEventStream.ts` invalidates the same keys (by
 * their first element) when a finance / portfolio / quote / asset event arrives on the SSE stream.
 */
import type { QueryClient } from '@tanstack/react-query';

export const FINANCE_KEYS = {
  assets: ['finance-assets'],
  allocation: ['finance-allocation'],
  retirement: ['finance-retirement'],
  candles: ['finance-candles'],
  marketCandles: ['finance-market-candles'],
  positions: ['finance-positions'],
  history: ['finance-portfolio-history'],
  allocationHistory: ['finance-allocation-history'],
  transactions: ['finance-transactions'],
  imports: ['finance-imports'],
} as const;

/** Everything a ledger change (transaction, import, undo) or a quote refresh can move. */
export function invalidateLedgerQueries(queryClient: QueryClient): void {
  for (const key of [
    FINANCE_KEYS.assets,
    FINANCE_KEYS.allocation,
    FINANCE_KEYS.retirement,
    FINANCE_KEYS.positions,
    FINANCE_KEYS.history,
    FINANCE_KEYS.allocationHistory,
    FINANCE_KEYS.transactions,
    FINANCE_KEYS.imports,
  ]) {
    void queryClient.invalidateQueries({ queryKey: key });
  }
}

/** After quotes / market data were refreshed: prices, candles and every derived view. */
export function invalidateMarketQueries(queryClient: QueryClient): void {
  invalidateLedgerQueries(queryClient);
  void queryClient.invalidateQueries({ queryKey: FINANCE_KEYS.candles });
  void queryClient.invalidateQueries({ queryKey: FINANCE_KEYS.marketCandles });
}
