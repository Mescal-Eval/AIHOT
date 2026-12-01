// Technical indicators as pure functions over daily candles. Everything the stance, the rules and
// the key levels say is computed here and in levels.ts — the model never invents numbers.
import type { DailyCandle } from "./candles.ts";

/** Simple moving average of the last n closes; null until n closes exist. */
export function sma(closes: number[], n: number): number | null {
  if (closes.length < n) return null;
  const window = closes.slice(-n);
  return window.reduce((t, v) => t + v, 0) / n;
}

/** Exponential moving average, seeded with the first value. */
export function ema(values: number[], n: number): number | null {
  if (values.length < n) return null;
  const k = 2 / (n + 1);
  let e = values.slice(0, n).reduce((t, v) => t + v, 0) / n;
  for (const v of values.slice(n)) e = v * k + e * (1 - k);
  return e;
}

/** Wilder's RSI on close-to-close changes. */
export function rsi(closes: number[], n = 14): number | null {
  if (closes.length < n + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgGain = gain / n;
  let avgLoss = loss / n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (n - 1) + Math.max(d, 0)) / n;
    avgLoss = (avgLoss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (avgLoss === 0) return 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

export interface Macd {
  macd: number;
  signal: number;
  histogram: number;
}

/** MACD(12,26,9) on closes. */
export function macd(closes: number[]): Macd | null {
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  if (!ema12.length || !ema26.length) return null;
  // The shorter series runs ahead; align the two at the tail before diffing.
  const offset = ema12.length - ema26.length;
  const line: number[] = [];
  for (let i = 0; i < ema26.length; i++) line.push(ema12[i + offset]! - ema26[i]!);
  if (line.length < 9) return null;
  const signalSeries = emaSeries(line, 9);
  const macdLine = line.at(-1)!;
  const signal = signalSeries.at(-1)!;
  return { macd: macdLine, signal, histogram: macdLine - signal };
}

/** Full EMA series (null-free once seeded), so MACD can diff two series. */
function emaSeries(values: number[], n: number): number[] {
  if (values.length < n) return [];
  const k = 2 / (n + 1);
  const out: number[] = [];
  let e = values.slice(0, n).reduce((t, v) => t + v, 0) / n;
  out.push(e);
  for (const v of values.slice(n)) {
    e = v * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

export interface Bollinger {
  middle: number;
  upper: number;
  lower: number;
}

/** Bollinger bands (n closes, k standard deviations). */
export function bollinger(closes: number[], n = 20, k = 2): Bollinger | null {
  const middle = sma(closes, n);
  if (middle === null) return null;
  const window = closes.slice(-n);
  const variance = window.reduce((t, v) => t + (v - middle) ** 2, 0) / n;
  const sd = Math.sqrt(variance);
  return { middle, upper: middle + k * sd, lower: middle - k * sd };
}

/** Wilder's ATR over daily bars. */
export function atr(bars: DailyCandle[], n = 14): number | null {
  if (bars.length < n + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i]!;
    const prev = bars[i - 1]!.close;
    trs.push(Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev)));
  }
  let value = trs.slice(0, n).reduce((t, v) => t + v, 0) / n;
  for (const tr of trs.slice(n)) value = (value * (n - 1) + tr) / n;
  return value;
}

export interface Donchian {
  upper: number;
  lower: number;
}

/** Highest high / lowest low of the last n bars, excluding today's. */
export function donchian(bars: DailyCandle[], n = 20): Donchian | null {
  const window = bars.slice(-n - 1, -1);
  if (window.length < n) return null;
  return {
    upper: Math.max(...window.map((b) => b.high)),
    lower: Math.min(...window.map((b) => b.low)),
  };
}

/** Annualised realized volatility: stdev of daily log returns × √252, in percent. */
export function realizedVol(closes: number[], n = 20): number | null {
  if (closes.length < n + 1) return null;
  const returns: number[] = [];
  for (let i = closes.length - n; i < closes.length; i++) returns.push(Math.log(closes[i]! / closes[i - 1]!));
  const mean = returns.reduce((t, v) => t + v, 0) / returns.length;
  const variance = returns.reduce((t, v) => t + (v - mean) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance * 252) * 100;
}

/** Drawdown from the strongest close of the last n bars, in percent (≤ 0). */
export function drawdown(closes: number[], n = 250): number | null {
  const window = closes.slice(-n);
  if (!window.length) return null;
  const peak = Math.max(...window);
  return ((window.at(-1)! - peak) / peak) * 100;
}

/** Pearson correlation of the last n daily closes of two series (aligned by position). */
export function correlation(a: number[], b: number[], n = 30): number | null {
  if (a.length < n || b.length < n) return null;
  const xa = a.slice(-n);
  const xb = b.slice(-n);
  const ma = xa.reduce((t, v) => t + v, 0) / n;
  const mb = xb.reduce((t, v) => t + v, 0) / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    const da = xa[i]! - ma;
    const db = xb[i]! - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  if (va === 0 || vb === 0) return null;
  return cov / Math.sqrt(va * vb);
}

/** How many closes sit within ±tolerance of the level in the last n bars ("touches"). */
export function touches(closes: number[], level: number, tolerance: number, n = 60): number {
  return closes.slice(-n).filter((c) => Math.abs(c - level) <= tolerance).length;
}

/** 5-bar momentum, in percent. */
export function momentum(closes: number[], n = 5): number | null {
  if (closes.length < n + 1) return null;
  const past = closes.at(-1 - n)!;
  return ((closes.at(-1)! - past) / past) * 100;
}
