/** Pure helpers of the Stock Cycle view (`/finance/stock-cycle`). */
import { formatBrlCents, formatUsdCents } from '../../shared/format';
import type { AssetCurrency } from './api';

/** Formats cents in the asset's own currency (`R$ 1.234,56` or `$ 1,234.56`). */
export function formatAssetMoney(cents: unknown, currency: AssetCurrency = 'BRL'): string {
  return currency === 'USD' ? formatUsdCents(cents) : formatBrlCents(cents);
}
