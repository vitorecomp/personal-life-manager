/**
 * Test double of `lightweight-charts` (jsdom has no canvas). Use it with
 * `vi.mock('lightweight-charts', () => import('./testing/lightweightChartsMock'))`; every chart
 * and series it creates is recorded in `chartMock` so tests can assert on options and data.
 */
import { vi } from 'vitest';

export interface MockSeries {
  kind: string;
  options: Record<string, any>;
  data: any[];
  setData: ReturnType<typeof vi.fn>;
  applyOptions: ReturnType<typeof vi.fn>;
}

export interface MockChart {
  options: Record<string, any>;
  series: MockSeries[];
  removed: boolean;
  crosshairHandlers: Array<(param: any) => void>;
  applyOptions: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  addSeries: ReturnType<typeof vi.fn>;
  removeSeries: ReturnType<typeof vi.fn>;
  markers: any[];
}

export const chartMock = {
  charts: [] as MockChart[],
  reset() {
    this.charts.length = 0;
  },
  last(): MockChart | undefined {
    return this.charts[this.charts.length - 1];
  },
};

export const CandlestickSeries = { type: 'Candlestick' };
export const LineSeries = { type: 'Line' };
export const HistogramSeries = { type: 'Histogram' };
export const AreaSeries = { type: 'Area' };
export const ColorType = { Solid: 'solid', VerticalGradient: 'gradient' };
export const CrosshairMode = { Normal: 0, Magnet: 1, Hidden: 2, MagnetOHLC: 3 };
export const LineStyle = { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3, SparseDotted: 4 };

function merge(target: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof v !== 'function') {
      target[k] = merge({ ...(target[k] ?? {}) }, v);
    } else {
      target[k] = v;
    }
  }
  return target;
}

export const createChart = vi.fn((_container: HTMLElement, options: Record<string, any> = {}) => {
  const chart: MockChart = {
    options: merge({}, options),
    series: [],
    removed: false,
    crosshairHandlers: [],
    markers: [],
    applyOptions: vi.fn((patch: Record<string, any>) => {
      merge(chart.options, patch);
    }),
    remove: vi.fn(() => {
      chart.removed = true;
    }),
    addSeries: vi.fn((definition: { type: string }, seriesOptions: Record<string, any> = {}) => {
      const series: MockSeries = {
        kind: definition.type,
        options: { ...seriesOptions },
        data: [],
        setData: vi.fn((data: any[]) => {
          series.data = data;
        }),
        applyOptions: vi.fn((patch: Record<string, any>) => {
          Object.assign(series.options, patch);
        }),
      };
      chart.series.push(series);
      return series;
    }),
    removeSeries: vi.fn((series: MockSeries) => {
      chart.series = chart.series.filter((s) => s !== series);
    }),
  };
  const api = {
    ...chart,
    applyOptions: chart.applyOptions,
    remove: chart.remove,
    addSeries: chart.addSeries,
    removeSeries: chart.removeSeries,
    subscribeCrosshairMove: vi.fn((fn: (param: any) => void) => chart.crosshairHandlers.push(fn)),
    unsubscribeCrosshairMove: vi.fn((fn: (param: any) => void) => {
      chart.crosshairHandlers = chart.crosshairHandlers.filter((h) => h !== fn);
    }),
    timeScale: () => ({ fitContent: vi.fn(), applyOptions: vi.fn() }),
    priceScale: () => ({ applyOptions: vi.fn() }),
  };
  chartMock.charts.push(chart);
  return api;
});

export const createSeriesMarkers = vi.fn((_series: unknown, markers: any[] = []) => {
  const chart = chartMock.last();
  if (chart) chart.markers = markers;
  return {
    setMarkers: vi.fn((next: any[]) => {
      const current = chartMock.last();
      if (current) current.markers = next;
    }),
    detach: vi.fn(),
  };
});
