// Key levels: where a gold market watches. Built by rule from the daily bars and yesterday's
// close — pivot points, Donchian bounds, moving averages, round numbers, the year's extremes —
// then clustered by proximity so near-identical lines report once, strongest first.
import { atr, sma, touches } from "./indicators.ts";
import type { DailyCandle } from "./candles.ts";

export interface Level {
  price: number;
  kind: string;
  /** How many recent closes sat within the cluster tolerance; higher = watched more. */
  weight: number;
  /** The round number inside the cluster when another line names it: the confluence is worth showing. */
  near?: number;
}

export interface LevelSet {
  symbol: string;
  day: string;
  reference: number;
  resistance: Level[];
  support: Level[];
  /** The day's pivot point, for the panel. */
  pivot: number | null;
}

const MAX_PER_SIDE = 3;
const ROUND = "整数关口";

/**
 * Levels within `tolerance` of each other report once. The cluster takes the price and kind of a
 * line read off a chart (a pivot, a mean, a range bound) and notes the round number beside it:
 * reporting "整数关口 3750" for a 20-day mean at 3780 hid the line itself, 30 dollars off.
 */
export function clusterLevels(levels: Level[], tolerance: number): Level[] {
  const sorted = [...levels].sort((a, b) => a.price - b.price);
  const out: Level[] = [];
  for (const level of sorted) {
    const last = out.at(-1);
    if (last && Math.abs(level.price - last.price) <= tolerance) {
      last.weight += level.weight;
      const round = level.kind === ROUND;
      if (last.kind === ROUND && !round) {
        out[out.length - 1] = { price: level.price, kind: level.kind, weight: last.weight, near: last.price };
      } else if (round && last.near === undefined) {
        last.near = level.price;
      }
      continue;
    }
    out.push({ ...level });
  }
  return out.sort((a, b) => b.weight - a.weight || a.price - b.price);
}

export function keyLevels(symbol: string, day: string, bars: DailyCandle[], roundStep: number | null): LevelSet | null {
  if (bars.length < 30) return null;
  const history = bars.slice(0, -1);
  const last = bars.at(-1)!;
  const reference = last.close;
  const atr14 = atr(bars, 14);
  const tolerance = atr14 !== null ? atr14 * 0.4 : reference * 0.004;

  const candidates: Level[] = [];

  // Classic floor-trader pivots from the previous day.
  if (history.length) {
    const prev = history.at(-1)!;
    const pivot = (prev.high + prev.low + prev.close) / 3;
    candidates.push(
      { price: 2 * pivot - prev.low, kind: "阻力R1", weight: 2 },
      { price: 2 * pivot - prev.high, kind: "支撑S1", weight: 2 },
      { price: pivot + (prev.high - prev.low), kind: "阻力R2", weight: 1 },
      { price: pivot - (prev.high - prev.low), kind: "支撑S2", weight: 1 },
    );
  }
  // Donchian bounds: 20-day breakout watch, 55-day range.
  for (const n of [20, 55]) {
    const window = history.slice(-n);
    if (window.length < n) continue;
    candidates.push({ price: Math.max(...window.map((b) => b.high)), kind: `${n}日高点`, weight: n === 20 ? 2 : 1 });
    candidates.push({ price: Math.min(...window.map((b) => b.low)), kind: `${n}日低点`, weight: n === 20 ? 2 : 1 });
  }
  // Moving averages the market actually quotes.
  const closes = bars.map((b) => b.close);
  for (const n of [5, 10, 20, 60, 120, 250]) {
    const value = sma(closes, n);
    if (value !== null) candidates.push({ price: value, kind: `${n}日均线`, weight: n <= 20 ? 2 : 1 });
  }
  // The year's extremes.
  const year = bars.slice(-250);
  if (year.length) {
    candidates.push({ price: Math.max(...year.map((b) => b.high)), kind: "年内高点", weight: 2 });
    candidates.push({ price: Math.min(...year.map((b) => b.low)), kind: "年内低点", weight: 2 });
  }
  // Round numbers near the market.
  if (roundStep) {
    const span = reference * 0.12;
    const first = Math.floor((reference - span) / roundStep) * roundStep;
    for (let p = first; p <= reference + span; p += roundStep) {
      if (p <= 0) continue;
      candidates.push({ price: p, kind: ROUND, weight: touches(closes, p, tolerance) });
    }
  }

  // A line the price is already at is not a level. Such candidates go before clustering: kept, a
  // mean just inside the margin would swallow the round number just outside it into its cluster.
  const margin = tolerance * 0.5;
  const live = candidates.filter((c) => Number.isFinite(c.price) && c.price > 0 && Math.abs(c.price - reference) > margin);
  const clustered = clusterLevels(live, tolerance);
  const resistance = clustered.filter((l) => l.price > reference)
    .sort((a, b) => a.price - b.price).slice(0, MAX_PER_SIDE).sort((a, b) => b.price - a.price);
  const support = clustered.filter((l) => l.price < reference)
    .sort((a, b) => b.price - a.price).slice(0, MAX_PER_SIDE);
  const pivot = history.length ? (history.at(-1)!.high + history.at(-1)!.low + history.at(-1)!.close) / 3 : null;
  return { symbol, day, reference, resistance, support, pivot };
}
