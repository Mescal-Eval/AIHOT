// Technical indicators as pure functions over bars: daily ones for the stance, the rules and the
// key levels, every time frame's for the classic signals. Everything they say is computed here and
// in levels.ts — the model never invents numbers.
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
  return rsiSeries(closes, n).at(-1) ?? null;
}

const rsiValue = (avgGain: number, avgLoss: number) => (avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));

/** RSI at every index (null until n + 1 closes exist), the same recursion as `rsi`. */
export function rsiSeries(closes: number[], n = 14): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  if (closes.length < n + 1) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgGain = gain / n;
  let avgLoss = loss / n;
  out[n] = rsiValue(avgGain, avgLoss);
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    avgGain = (avgGain * (n - 1) + Math.max(d, 0)) / n;
    avgLoss = (avgLoss * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = rsiValue(avgGain, avgLoss);
  }
  return out;
}

/** Simple moving average ending at every index (null until n closes exist). */
export function smaSeries(closes: number[], n: number): Array<number | null> {
  const out: Array<number | null> = [];
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i]!;
    if (i >= n) sum -= closes[i - n]!;
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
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

/** The MACD histogram at every index (null until the signal line exists), built the way `macd` builds it. */
export function macdHistogramSeries(closes: number[]): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null);
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  if (!ema12.length || !ema26.length) return out;
  const offset = ema12.length - ema26.length;
  const line: number[] = [];
  for (let i = 0; i < ema26.length; i++) line.push(ema12[i + offset]! - ema26[i]!);
  if (line.length < 9) return out;
  const signal = emaSeries(line, 9);
  // The signal line runs nine bars behind the MACD line; the two are aligned at the tail.
  for (let j = 0; j < signal.length; j++) out[closes.length - signal.length + j] = line[line.length - signal.length + j]! - signal[j]!;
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

/** Bollinger bands ending at every index (null until n closes exist). */
export function bollingerSeries(closes: number[], n = 20, k = 2): Array<Bollinger | null> {
  const out: Array<Bollinger | null> = [];
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i]!;
    squares += closes[i]! ** 2;
    if (i >= n) {
      sum -= closes[i - n]!;
      squares -= closes[i - n]! ** 2;
    }
    if (i < n - 1) {
      out.push(null);
      continue;
    }
    const middle = sum / n;
    // A window that sits on one price rounds to a hair below zero; its band has no width.
    const sd = Math.sqrt(Math.max(0, squares / n - middle * middle));
    out.push({ middle, upper: middle + k * sd, lower: middle - k * sd });
  }
  return out;
}

/** Wilder's ATR over daily bars. */
export function atr(bars: DailyCandle[], n = 14): number | null {
  return atrSeries(bars, n).at(-1) ?? null;
}

/** Wilder's ATR at every index (null until n + 1 bars exist), the same recursion as `atr`. */
export function atrSeries(bars: DailyCandle[], n = 14): Array<number | null> {
  const out: Array<number | null> = new Array(bars.length).fill(null);
  if (bars.length < n + 1) return out;
  const range = (i: number) => Math.max(bars[i]!.high - bars[i]!.low, Math.abs(bars[i]!.high - bars[i - 1]!.close), Math.abs(bars[i]!.low - bars[i - 1]!.close));
  let value = 0;
  for (let i = 1; i <= n; i++) value += range(i);
  value /= n;
  out[n] = value;
  for (let i = n + 1; i < bars.length; i++) {
    value = (value * (n - 1) + range(i)) / n;
    out[i] = value;
  }
  return out;
}

export interface Kdj {
  k: number;
  d: number;
}

/**
 * KDJ(9,3,3) at every index (null until n bars exist): the close's place in the last n bars' range
 * (the raw value), then K and D, each two thirds its last value and one third the new one, seeded at 50.
 */
export function kdjSeries(bars: DailyCandle[], n = 9): Array<Kdj | null> {
  const out: Array<Kdj | null> = [];
  let k = 50;
  let d = 50;
  for (let i = 0; i < bars.length; i++) {
    if (i < n - 1) {
      out.push(null);
      continue;
    }
    const window = bars.slice(i - n + 1, i + 1);
    const high = Math.max(...window.map((b) => b.high));
    const low = Math.min(...window.map((b) => b.low));
    const raw = high === low ? 50 : ((bars[i]!.close - low) / (high - low)) * 100;
    k = (2 * k + raw) / 3;
    d = (2 * d + k) / 3;
    out.push({ k, d });
  }
  return out;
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
