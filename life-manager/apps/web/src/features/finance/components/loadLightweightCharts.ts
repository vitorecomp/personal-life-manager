/**
 * Lazy loader of TradingView Lightweight Charts (`lightweight-charts@5.3.0`, Apache-2.0). The
 * dynamic `import()` keeps the library in its own chunk: it is fetched the first time a
 * `<TradingChart>` mounts, never with the app's main bundle.
 */
export type LightweightChartsModule = typeof import('lightweight-charts');

let pending: Promise<LightweightChartsModule> | null = null;

export function loadLightweightCharts(): Promise<LightweightChartsModule> {
  if (!pending) {
    pending = import('lightweight-charts').catch((err: unknown) => {
      // Let a later mount retry (e.g. the chunk failed to download once).
      pending = null;
      throw err;
    });
  }
  return pending;
}
