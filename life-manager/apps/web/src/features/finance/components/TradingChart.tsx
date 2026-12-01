/**
 * `<TradingChart>`: the finance views' canvas chart, a thin wrapper over TradingView Lightweight
 * Charts™ (Copyright (c) TradingView, Inc., https://www.tradingview.com/, Apache-2.0). The library
 * is loaded lazily (`loadLightweightCharts`); its attribution logo is turned off and the pages that
 * show charts carry a text credit with the link instead (`<ChartCredit>`).
 *
 * Candlesticks with an optional volume histogram, SMA overlays, extra lines (invested capital,
 * benchmark indexes) and event markers, in the FUI palette. A crosshair readout in the mono font
 * shows the bar / values under the cursor (the last bar otherwise). In privacy mode a currency
 * chart hides its price axis and the readout's amounts; percentages and index points stay.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ColorType,
  CrosshairMode,
  DeepPartial,
  ChartOptions,
  LineStyle,
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  MouseEventParams,
  SeriesMarker,
  SeriesType,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import { FUI_TOKENS, formatMaskedCurrency, usePrivacyMask } from '@hermes/ui';
import type { AssetCurrency } from '../financeModel';
import {
  computeSma,
  formatChartMoney,
  formatChartNumber,
  formatChartTime,
  formatCompactVolume,
  formatSignedPct,
  type ChartLinePoint,
  type ChartMarker,
} from '../marketModel';
import { loadLightweightCharts, type LightweightChartsModule } from './loadLightweightCharts';

export const TRADING_CHART_COLORS = {
  background: FUI_TOKENS.bgCarbon,
  grid: '#1A1D26',
  border: FUI_TOKENS.borderHairline,
  text: FUI_TOKENS.inkStark,
  textMuted: FUI_TOKENS.inkMuted,
  up: FUI_TOKENS.accentPhosphor,
  down: FUI_TOKENS.accentOrange,
  volumeUp: 'rgba(168, 240, 64, 0.35)',
  volumeDown: 'rgba(248, 124, 24, 0.35)',
  overlay: FUI_TOKENS.accentCyan,
  dividend: FUI_TOKENS.accentCyan,
  split: FUI_TOKENS.accentAmber,
} as const;

export const SMA_COLORS: Record<number, string> = {
  20: FUI_TOKENS.accentCyan,
  50: FUI_TOKENS.accentAmber,
};

/** How the chart's values read: money (masked in privacy mode), index points, percentages. */
export type ChartValueKind = 'currency' | 'index' | 'percent' | 'number';

export interface TradingCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface TradingLine {
  id: string;
  label: string;
  color: string;
  data: ChartLinePoint[];
  dashed?: boolean;
  lineWidth?: 1 | 2 | 3 | 4;
}

export interface TradingChartProps {
  candles?: TradingCandle[];
  lines?: TradingLine[];
  markers?: ChartMarker[];
  showVolume?: boolean;
  smaPeriods?: number[];
  valueKind?: ChartValueKind;
  currency?: AssetCurrency;
  /** Defaults to the app's privacy mask. */
  privacyMasked?: boolean;
  /** Intraday bars: times are shown in the browser's time zone and the axis shows hours. */
  intraday?: boolean;
  height?: number;
  emptyLabel?: string;
  ariaLabel?: string;
  'data-testid'?: string;
  'data-symbol'?: string;
}

type ChartStatus = 'loading' | 'ready' | 'error';

const MASK = '••••••';

/** The value of `points` at `time`, or at the last point before it. */
export function valueAtOrBefore(points: ReadonlyArray<ChartLinePoint>, time: number): number | null {
  let lo = 0;
  let hi = points.length - 1;
  let found: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = points[mid]!;
    if (p.time <= time) {
      found = p.value;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Formats one readout / axis value for the chart's kind (`null` mask = shown). */
export function formatChartValue(
  value: number,
  kind: ChartValueKind,
  currency: AssetCurrency,
  masked: boolean,
): string {
  if (kind === 'currency') return masked ? formatMaskedCurrency(value, currency) : formatChartMoney(value, currency);
  if (kind === 'percent') return formatSignedPct(value);
  if (kind === 'index') return value.toFixed(2);
  return formatChartNumber(value, currency);
}

function axisFormatter(kind: ChartValueKind, currency: AssetCurrency, masked: boolean): (price: number) => string {
  if (kind === 'currency') {
    return masked ? () => MASK : (price) => formatChartNumber(price, currency);
  }
  if (kind === 'percent') return (price) => `${price.toFixed(1)}%`;
  if (kind === 'index') return (price) => price.toFixed(1);
  return (price) => formatChartNumber(price, currency);
}

function baseOptions(
  width: number,
  height: number,
  intraday: boolean,
  formatter: (price: number) => string,
  masked: boolean,
): DeepPartial<ChartOptions> {
  return {
    width,
    height,
    layout: {
      background: { type: 'solid' as ColorType, color: TRADING_CHART_COLORS.background },
      textColor: TRADING_CHART_COLORS.textMuted,
      fontFamily: FUI_TOKENS.fontMono,
      fontSize: 12,
      attributionLogo: false,
    },
    grid: {
      vertLines: { color: TRADING_CHART_COLORS.grid },
      horzLines: { color: TRADING_CHART_COLORS.grid },
    },
    crosshair: {
      mode: 0 as CrosshairMode,
      vertLine: { color: TRADING_CHART_COLORS.textMuted, labelBackgroundColor: FUI_TOKENS.bgPanel },
      horzLine: {
        color: TRADING_CHART_COLORS.textMuted,
        labelBackgroundColor: FUI_TOKENS.bgPanel,
        labelVisible: !masked,
      },
    },
    rightPriceScale: { borderColor: TRADING_CHART_COLORS.border, visible: !masked },
    timeScale: {
      borderColor: TRADING_CHART_COLORS.border,
      timeVisible: intraday,
      secondsVisible: false,
    },
    localization: { priceFormatter: formatter },
  };
}

export function TradingChart({
  candles = [],
  lines = [],
  markers = [],
  showVolume = false,
  smaPeriods = [],
  valueKind = 'currency',
  currency = 'BRL',
  privacyMasked,
  intraday = false,
  height = 320,
  emptyLabel = 'NO DATA FOR THIS RANGE',
  ariaLabel = 'Price chart',
  'data-testid': dataTestId,
  'data-symbol': dataSymbol,
}: TradingChartProps) {
  const ctxPrivacy = usePrivacyMask();
  const masked = Boolean(privacyMasked ?? ctxPrivacy.isMasked) && valueKind === 'currency';

  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const libRef = useRef<LightweightChartsModule | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lineSeriesRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map());
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const [status, setStatus] = useState<ChartStatus>('loading');
  const [hoverTime, setHoverTime] = useState<number | null>(null);

  // Intraday bars are UTC instants; the chart labels times as UTC, so shift them to local time.
  const shift = useMemo(() => (intraday ? -new Date().getTimezoneOffset() * 60 : 0), [intraday]);

  const chartCandles = useMemo(
    () => candles.map((c) => ({ ...c, time: c.time + shift })),
    [candles, shift],
  );

  const allLines = useMemo<TradingLine[]>(() => {
    const smaLines: TradingLine[] = smaPeriods
      .filter((p) => p > 1)
      .map((p) => ({
        id: `sma-${p}`,
        label: `SMA ${p}`,
        color: SMA_COLORS[p] ?? TRADING_CHART_COLORS.overlay,
        data: computeSma(chartCandles, p),
        lineWidth: 1 as const,
      }));
    const shifted = lines.map((l) => ({ ...l, data: shift ? l.data.map((p) => ({ ...p, time: p.time + shift })) : l.data }));
    return [...shifted, ...smaLines];
  }, [lines, smaPeriods, chartCandles, shift]);

  const chartMarkers = useMemo(
    () => markers.map((m) => ({ ...m, time: m.time + shift })),
    [markers, shift],
  );

  const isEmpty = chartCandles.length === 0 && allLines.every((l) => l.data.length === 0);

  // Create the chart once (after the library loads), dispose it on unmount.
  useEffect(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    const lineSeries = lineSeriesRef.current;
    const onCrosshair = (param: MouseEventParams<Time>) => {
      setHoverTime(param.point && typeof param.time === 'number' ? param.time : null);
    };

    loadLightweightCharts()
      .then((lib) => {
        const host = hostRef.current;
        if (disposed || !host) return;
        // The library needs a real browser (canvas + matchMedia); without them show a fallback
        // instead of letting its render loop throw later.
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
          setStatus('error');
          return;
        }
        let chart: IChartApi;
        try {
          chart = lib.createChart(
            host,
            baseOptions(host.clientWidth || 600, height, intraday, axisFormatter(valueKind, currency, masked), masked),
          );
        } catch {
          setStatus('error');
          return;
        }
        libRef.current = lib;
        chartRef.current = chart;
        chart.subscribeCrosshairMove(onCrosshair);
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver((entries) => {
            const width = Math.floor(entries[0]?.contentRect.width ?? 0);
            if (width > 0) chartRef.current?.applyOptions({ width });
          });
          resizeObserver.observe(host);
        }
        setStatus('ready');
      })
      .catch(() => {
        if (!disposed) setStatus('error');
      });

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      const chart = chartRef.current;
      if (chart) {
        chart.unsubscribeCrosshairMove(onCrosshair);
        chart.remove();
      }
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      markersRef.current = null;
      lineSeries.clear();
    };
    // The chart is created once; later prop changes are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Axis, crosshair label and formatter follow the privacy mask, value kind and height.
  useEffect(() => {
    const chart = chartRef.current;
    if (status !== 'ready' || !chart) return;
    chart.applyOptions({
      height,
      rightPriceScale: { visible: !masked },
      crosshair: { horzLine: { labelVisible: !masked } },
      timeScale: { timeVisible: intraday },
      localization: { priceFormatter: axisFormatter(valueKind, currency, masked) },
    });
    const all: Array<ISeriesApi<SeriesType>> = [
      ...(candleSeriesRef.current ? [candleSeriesRef.current] : []),
      ...lineSeriesRef.current.values(),
    ];
    for (const series of all) series.applyOptions({ lastValueVisible: !masked });
  }, [status, masked, valueKind, currency, height, intraday]);

  // Series data: candles, volume, lines (incl. SMA) and markers.
  useEffect(() => {
    const chart = chartRef.current;
    const lib = libRef.current;
    if (status !== 'ready' || !chart || !lib) return;
    const toTime = (t: number) => t as UTCTimestamp;

    if (chartCandles.length > 0) {
      if (!candleSeriesRef.current) {
        candleSeriesRef.current = chart.addSeries(lib.CandlestickSeries, {
          upColor: TRADING_CHART_COLORS.up,
          downColor: TRADING_CHART_COLORS.down,
          borderUpColor: TRADING_CHART_COLORS.up,
          borderDownColor: TRADING_CHART_COLORS.down,
          wickUpColor: TRADING_CHART_COLORS.up,
          wickDownColor: TRADING_CHART_COLORS.down,
          lastValueVisible: !masked,
        });
      }
      candleSeriesRef.current.setData(
        chartCandles.map((c) => ({ time: toTime(c.time), open: c.open, high: c.high, low: c.low, close: c.close })),
      );
    } else if (candleSeriesRef.current) {
      markersRef.current?.detach();
      markersRef.current = null;
      chart.removeSeries(candleSeriesRef.current);
      candleSeriesRef.current = null;
    }

    const wantVolume = showVolume && chartCandles.length > 0;
    if (wantVolume) {
      if (!volumeSeriesRef.current) {
        volumeSeriesRef.current = chart.addSeries(lib.HistogramSeries, {
          priceScaleId: 'volume',
          priceFormat: { type: 'volume' },
          lastValueVisible: false,
          priceLineVisible: false,
        });
        chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });
      }
      volumeSeriesRef.current.setData(
        chartCandles.map((c) => ({
          time: toTime(c.time),
          value: c.volume ?? 0,
          color: c.close >= c.open ? TRADING_CHART_COLORS.volumeUp : TRADING_CHART_COLORS.volumeDown,
        })),
      );
    } else if (volumeSeriesRef.current) {
      chart.removeSeries(volumeSeriesRef.current);
      volumeSeriesRef.current = null;
    }

    const wanted = new Set(allLines.map((l) => l.id));
    for (const [id, series] of lineSeriesRef.current) {
      if (!wanted.has(id)) {
        chart.removeSeries(series);
        lineSeriesRef.current.delete(id);
      }
    }
    for (const line of allLines) {
      const options = {
        color: line.color,
        lineWidth: line.lineWidth ?? 2,
        lineStyle: (line.dashed ? 2 : 0) as LineStyle,
        lastValueVisible: !masked,
        priceLineVisible: false,
        crosshairMarkerVisible: true,
      } as const;
      let series = lineSeriesRef.current.get(line.id);
      if (!series) {
        series = chart.addSeries(lib.LineSeries, options);
        lineSeriesRef.current.set(line.id, series);
      } else {
        series.applyOptions(options);
      }
      series.setData(line.data.map((p) => ({ time: toTime(p.time), value: p.value })));
    }

    if (candleSeriesRef.current) {
      const markerData: SeriesMarker<Time>[] = chartMarkers.map((m) => ({
        time: toTime(m.time),
        position: m.kind === 'split' ? 'aboveBar' : 'belowBar',
        shape: m.kind === 'split' ? 'square' : 'circle',
        color: m.kind === 'split' ? TRADING_CHART_COLORS.split : TRADING_CHART_COLORS.dividend,
        text: masked ? m.maskedText : m.text,
      }));
      if (!markersRef.current) {
        markersRef.current = lib.createSeriesMarkers(candleSeriesRef.current, markerData);
      } else {
        markersRef.current.setMarkers(markerData);
      }
    }

    chart.timeScale().fitContent();
  }, [status, chartCandles, allLines, chartMarkers, showVolume, masked]);

  // Readout: the hovered bar, or the last one.
  const readout = useMemo(() => {
    const lastTime = Math.max(
      chartCandles[chartCandles.length - 1]?.time ?? Number.NEGATIVE_INFINITY,
      ...allLines.map((l) => l.data[l.data.length - 1]?.time ?? Number.NEGATIVE_INFINITY),
    );
    const time = hoverTime ?? (Number.isFinite(lastTime) ? lastTime : null);
    if (time === null) return null;
    const candle = chartCandles.find((c) => c.time === time) ?? null;
    return {
      time,
      candle,
      lines: allLines
        .map((l) => ({ id: l.id, label: l.label, color: l.color, value: valueAtOrBefore(l.data, time) }))
        .filter((l): l is { id: string; label: string; color: string; value: number } => l.value !== null),
    };
  }, [hoverTime, chartCandles, allLines]);

  const fmt = (v: number) => formatChartValue(v, valueKind, currency, masked);

  return (
    <div
      data-testid={dataTestId ?? 'trading-chart'}
      data-fui="trading-chart"
      data-symbol={dataSymbol}
      data-status={status}
      data-candle-count={chartCandles.length}
      data-line-count={allLines.length}
      data-privacy-masked={masked ? 'true' : 'false'}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        minWidth: 0,
        backgroundColor: TRADING_CHART_COLORS.background,
        border: `1px solid ${FUI_TOKENS.borderHairline}`,
        padding: '8px',
        fontFamily: FUI_TOKENS.fontMono,
        borderRadius: '0px',
        boxSizing: 'border-box',
      }}
    >
      <div
        data-chart-part="readout"
        aria-live="off"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '10px',
          minHeight: '18px',
          fontSize: '12px',
          color: TRADING_CHART_COLORS.textMuted,
          fontVariantNumeric: 'tabular-nums',
          borderRadius: '0px',
        }}
      >
        {readout && (
          <>
            <span data-readout="time" style={{ color: TRADING_CHART_COLORS.text }}>
              {formatChartTime(readout.time, intraday)}
            </span>
            {readout.candle && (
              <>
                <span data-readout="open">O {fmt(readout.candle.open)}</span>
                <span data-readout="high">H {fmt(readout.candle.high)}</span>
                <span data-readout="low">L {fmt(readout.candle.low)}</span>
                <span
                  data-readout="close"
                  style={{
                    color:
                      readout.candle.close >= readout.candle.open
                        ? TRADING_CHART_COLORS.up
                        : TRADING_CHART_COLORS.down,
                  }}
                >
                  C {fmt(readout.candle.close)}
                </span>
                {readout.candle.open > 0 && (
                  <span data-readout="change">
                    {formatSignedPct(((readout.candle.close - readout.candle.open) / readout.candle.open) * 100)}
                  </span>
                )}
                {showVolume && readout.candle.volume !== undefined && readout.candle.volume > 0 && (
                  <span data-readout="volume">V {formatCompactVolume(readout.candle.volume)}</span>
                )}
              </>
            )}
            {readout.lines.map((l) => (
              <span key={l.id} data-readout={`line-${l.id}`} style={{ color: l.color }}>
                {l.label} {fmt(l.value)}
              </span>
            ))}
          </>
        )}
      </div>
      <div style={{ position: 'relative', width: '100%', height: `${height}px`, borderRadius: '0px' }}>
        <div
          ref={hostRef}
          data-chart-part="canvas"
          role="img"
          aria-label={ariaLabel}
          style={{ position: 'absolute', inset: 0, borderRadius: '0px' }}
        />
        {(status !== 'ready' || isEmpty) && (
          <div
            data-chart-part="overlay"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '12px',
              color: TRADING_CHART_COLORS.textMuted,
              pointerEvents: 'none',
              borderRadius: '0px',
            }}
          >
            {status === 'error' ? 'CHART UNAVAILABLE' : status === 'loading' ? 'LOADING CHART…' : emptyLabel}
          </div>
        )}
      </div>
    </div>
  );
}

/** Text credit for the charts (the library's logo is off): name, link and copyright holder. */
export function ChartCredit() {
  return (
    <div
      data-testid="chart-credit"
      style={{
        fontSize: '12px',
        color: FUI_TOKENS.inkMuted,
        fontFamily: FUI_TOKENS.fontMono,
        borderTop: `1px solid ${FUI_TOKENS.borderHairline}`,
        paddingTop: '8px',
        borderRadius: '0px',
      }}
    >
      Charts by{' '}
      <a
        href="https://www.tradingview.com/"
        target="_blank"
        rel="noopener noreferrer"
        style={{ color: FUI_TOKENS.accentCyan, fontSize: '12px', borderRadius: '0px' }}
      >
        TradingView Lightweight Charts™
      </a>{' '}
      · © TradingView, Inc. (Apache-2.0)
    </div>
  );
}
