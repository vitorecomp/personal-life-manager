import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivacyMaskProvider } from '@hermes/ui';
import { chartMock } from '../testing/lightweightChartsMock';
import { TradingChart, formatChartValue, valueAtOrBefore, type TradingCandle } from './TradingChart';

vi.mock('lightweight-charts', () => import('../testing/lightweightChartsMock'));

const DAY = 86_400;
const D0 = 1_764_547_200;

const CANDLES: TradingCandle[] = Array.from({ length: 25 }, (_, i) => ({
  time: D0 + i * DAY,
  open: 100 + i,
  high: 102 + i,
  low: 99 + i,
  close: 101 + i,
  volume: 1000 + i,
}));

let resizeCallback: ((entries: Array<{ contentRect: { width: number } }>) => void) | null = null;
const disconnect = vi.fn();

function renderChart(ui: React.ReactElement, masked = false) {
  return render(
    <PrivacyMaskProvider storageKey={null} defaultMasked={masked}>
      {ui}
    </PrivacyMaskProvider>,
  );
}

async function readyChart() {
  await waitFor(() => expect(screen.getByTestId('trading-chart').getAttribute('data-status')).toBe('ready'));
  // Let the data effects that follow the "ready" render run before asserting on the series.
  await act(async () => {
    await Promise.resolve();
  });
  return chartMock.last()!;
}

describe('<TradingChart> (lightweight-charts mocked)', () => {
  beforeEach(() => {
    chartMock.reset();
    resizeCallback = null;
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: typeof resizeCallback) {
          resizeCallback = cb;
        }
        observe() {}
        disconnect() {
          disconnect();
        }
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('creates an FUI-styled chart without the attribution logo and feeds candles, volume, SMA and markers', async () => {
    renderChart(
      <TradingChart
        candles={CANDLES}
        showVolume
        smaPeriods={[20]}
        markers={[{ time: D0 + 3 * DAY, kind: 'dividend', text: 'D 0.52', maskedText: 'D' }]}
        currency="BRL"
      />,
    );
    const chart = await readyChart();
    expect(chart.options.layout.attributionLogo).toBe(false);
    expect(chart.options.layout.background.color).toBe('#08080B');
    expect(chart.options.layout.fontSize).toBe(12);
    expect(chart.options.grid.vertLines.color).toBe('#1A1D26');

    const candles = chart.series.find((s) => s.kind === 'Candlestick')!;
    expect(candles.options.upColor).toBe('#A8F040');
    expect(candles.options.downColor).toBe('#F87C18');
    expect(candles.data).toHaveLength(25);
    expect(candles.data[0]).toEqual({ time: D0, open: 100, high: 102, low: 99, close: 101 });

    const volume = chart.series.find((s) => s.kind === 'Histogram')!;
    expect(volume.data[0]).toMatchObject({ time: D0, value: 1000 });

    const sma = chart.series.find((s) => s.kind === 'Line')!;
    expect(sma.data).toHaveLength(6); // 25 bars − 20 + 1
    expect(sma.options.color).toBe('#2CE5F2');

    expect(chart.markers).toEqual([
      expect.objectContaining({ time: D0 + 3 * DAY, text: 'D 0.52', shape: 'circle', position: 'belowBar' }),
    ]);

    // Readout shows the last bar by default, in the mono font, with the change %
    expect(document.querySelector('[data-readout="close"]')?.textContent).toBe('C R$ 125,00');
    expect(document.querySelector('[data-readout="change"]')?.textContent).toBe('+0.81%');
    expect(document.querySelector('[data-readout="volume"]')?.textContent).toBe('V 1.0K');
    expect(document.querySelector('[data-readout="line-sma-20"]')).toBeTruthy();
  });

  it('follows the crosshair, resizes with its container and disposes the chart on unmount', async () => {
    const { unmount } = renderChart(<TradingChart candles={CANDLES} currency="USD" />);
    const chart = await readyChart();
    act(() => {
      chart.crosshairHandlers[0]!({ time: D0 + 2 * DAY, point: { x: 10, y: 10 }, seriesData: new Map() });
    });
    expect(document.querySelector('[data-readout="time"]')?.textContent).toBe('2025-12-03');
    expect(document.querySelector('[data-readout="open"]')?.textContent).toBe('O $ 102.00');
    act(() => {
      chart.crosshairHandlers[0]!({ time: undefined, point: undefined, seriesData: new Map() });
    });
    expect(document.querySelector('[data-readout="time"]')?.textContent).toBe('2025-12-25');

    act(() => resizeCallback?.([{ contentRect: { width: 777 } }]));
    expect(chart.options.width).toBe(777);

    unmount();
    expect(chart.removed).toBe(true);
    expect(disconnect).toHaveBeenCalled();
    expect(chart.crosshairHandlers).toHaveLength(0);
  });

  it('privacy mode hides the price axis and readout amounts of a currency chart; percentages stay', async () => {
    renderChart(
      <TradingChart
        candles={CANDLES}
        lines={[{ id: 'invested', label: 'INVESTED', color: '#2CE5F2', data: [{ time: D0, value: 90 }] }]}
        currency="BRL"
      />,
      true,
    );
    const chart = await readyChart();
    expect(screen.getByTestId('trading-chart').getAttribute('data-privacy-masked')).toBe('true');
    expect(chart.options.rightPriceScale.visible).toBe(false);
    expect(chart.options.crosshair.horzLine.labelVisible).toBe(false);
    expect(chart.options.localization.priceFormatter(1234.56)).toBe('••••••');
    const readout = document.querySelector('[data-chart-part="readout"]')!.textContent ?? '';
    expect(readout).toContain('R$ ••••••');
    expect(readout).not.toMatch(/\d{2},\d{2}/);
    expect(document.querySelector('[data-readout="change"]')?.textContent).toBe('+0.81%');
    expect(document.querySelector('[data-readout="line-invested"]')?.textContent).toBe('INVESTED R$ ••••••');
  });

  it('index charts are never masked and lines read on the index scale', async () => {
    renderChart(
      <TradingChart
        valueKind="index"
        lines={[
          { id: 'twr', label: 'TWR', color: '#F87C18', data: [{ time: D0, value: 100 }, { time: D0 + DAY, value: 104.25 }] },
          { id: 'cdi', label: 'CDI', color: '#F6F6F4', data: [{ time: D0, value: 100 }], dashed: true },
        ]}
      />,
      true,
    );
    const chart = await readyChart();
    expect(screen.getByTestId('trading-chart').getAttribute('data-privacy-masked')).toBe('false');
    expect(chart.options.rightPriceScale.visible).toBe(true);
    expect(chart.series.filter((s) => s.kind === 'Line')).toHaveLength(2);
    expect(chart.series.find((s) => s.options.lineStyle === 2)).toBeTruthy();
    expect(document.querySelector('[data-readout="line-twr"]')?.textContent).toBe('TWR 104.25');
    expect(document.querySelector('[data-readout="line-cdi"]')?.textContent).toBe('CDI 100.00');
  });

  it('shows the empty label without data and a fallback where the library cannot run', async () => {
    renderChart(<TradingChart candles={[]} emptyLabel="NOTHING HERE" />);
    await readyChart();
    expect(document.querySelector('[data-chart-part="overlay"]')?.textContent).toBe('NOTHING HERE');
    cleanup();

    vi.stubGlobal('matchMedia', undefined);
    renderChart(<TradingChart candles={CANDLES} />);
    await waitFor(() => expect(screen.getByTestId('trading-chart').getAttribute('data-status')).toBe('error'));
    expect(document.querySelector('[data-chart-part="overlay"]')?.textContent).toBe('CHART UNAVAILABLE');
  });

  it('helpers: value at or before a time, value formatting per kind', () => {
    const pts = [
      { time: 10, value: 1 },
      { time: 20, value: 2 },
      { time: 30, value: 3 },
    ];
    expect(valueAtOrBefore(pts, 5)).toBeNull();
    expect(valueAtOrBefore(pts, 20)).toBe(2);
    expect(valueAtOrBefore(pts, 25)).toBe(2);
    expect(valueAtOrBefore(pts, 99)).toBe(3);
    expect(formatChartValue(1234.5, 'currency', 'BRL', false)).toBe('R$ 1.234,50');
    expect(formatChartValue(1234.5, 'currency', 'USD', true)).toBe('$ ••••••');
    expect(formatChartValue(3.2, 'percent', 'BRL', true)).toBe('+3.20%');
    expect(formatChartValue(101.234, 'index', 'BRL', true)).toBe('101.23');
  });
});
