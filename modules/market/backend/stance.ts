// The day's direction background: one direction word with reasons, from a technical score
// (indicators) and a news sentiment score (selected articles the model classified). It is the
// daily trend the tape has been in, read once a day's bar closes on it — not what is happening this
// hour (backend/tape.ts), and not a forecast. Numbers come from code; the sentiment side is only
// allowed in when enough articles were classified.
import { bollinger, macd, momentum, rsi, sma } from "./indicators.ts";
import type { DailyCandle } from "./candles.ts";
import type { LevelSet } from "./levels.ts";

export type StanceWord = "bullish" | "bearish" | "range";

export interface SentimentEntry {
  direction: "bullish" | "bearish" | "neutral";
  confidence: number;
  classifiedAt: Date;
}

export interface StanceResult {
  symbol: string;
  day: string;
  stance: StanceWord;
  technical: number;
  sentiment: number;
  reasons: string[];
  coverage: number;
}

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));

/** How much past each open-ended indicator is read against. */
const NORM_WINDOW = 120;

/** The value at fraction `p` of the sample, smallest first (0 when there is no sample). */
function quantile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * p)]! : 0;
}

/**
 * An open-ended indicator — a mean gap, a MACD histogram, a momentum — has no natural unit: what
 * was a large value in a calm year is an everyday one when the daily range doubles, and against a
 * fixed divisor it sat pinned at the full vote on about half the days. So it is read against its
 * own recent size, the ninetieth percentile of its last 120 days: a full vote means "as strong as
 * the strongest tenth of the recent tape". Without a history to scale by, the sign alone votes.
 */
function againstOwnSize(value: number, history: number[]): number {
  const scale = quantile(history.slice(-NORM_WINDOW).map(Math.abs), 0.9);
  return clamp1(scale > 0 ? value / scale : Math.sign(value));
}

/** The open-ended indicators at each day of the tape, as of that day: price against MA20, MA5 against MA20, MACD histogram against price, five-day momentum. */
function openEnded(bars: DailyCandle[]): Array<{ trend: number; cross: number; macd: number; momentum: number }> {
  const closes = bars.map((b) => b.close);
  const out: Array<{ trend: number; cross: number; macd: number; momentum: number }> = [];
  // 35 closes are the least MACD(12,26,9) is defined on.
  for (let n = 35; n <= closes.length; n++) {
    const c = closes.slice(0, n);
    const price = c.at(-1)!;
    const ma20 = sma(c, 20)!;
    out.push({
      trend: (price - ma20) / ma20,
      cross: (sma(c, 5)! - ma20) / ma20,
      macd: macd(c)!.histogram / price,
      momentum: momentum(c, 5)!,
    });
  }
  return out;
}

/** The votes the technical score averages, each in [-1, 1]. */
export interface TechnicalVotes {
  /** Price against its 20-day mean. */
  trend: number;
  /** The 5-day mean against the 20-day mean. */
  cross: number;
  rsi: number;
  macd: number;
  momentum: number;
  /** Inside the Bollinger bands. */
  band: number;
  /** Where the close sits in the 55-day range. */
  range: number;
}

/**
 * The technical votes off daily bars. A higher close never votes lower than the one before it:
 * every vote rises with the price. (An earlier reading of "where the close sits between the nearest
 * support and resistance" went backwards each time the price crossed a line, as the line it passed
 * turned from resistance into support.)
 */
export function technicalVotes(bars: DailyCandle[]): TechnicalVotes | null {
  const closes = bars.map((b) => b.close);
  if (closes.length < 60) return null;
  const series = openEnded(bars);
  const today = series.at(-1)!;
  const before = series.slice(0, -1);
  const at = (key: keyof typeof today) => againstOwnSize(today[key], before.map((d) => d[key]));
  const price = closes.at(-1)!;
  const rsi14 = rsi(closes);
  const boll = bollinger(closes);
  const quarter = bars.slice(-55);
  const low = Math.min(...quarter.map((b) => b.low));
  const high = Math.max(...quarter.map((b) => b.high));
  return {
    trend: at("trend"),
    cross: at("cross"),
    rsi: rsi14 === null ? 0 : clamp1((rsi14 - 50) / 25),
    macd: at("macd"),
    momentum: at("momentum"),
    band: boll && boll.upper > boll.lower ? clamp1(((price - boll.middle) / ((boll.upper - boll.lower) / 2)) * 0.5) : 0,
    range: high > low ? clamp1(((price - low) / (high - low)) * 2 - 1) : 0,
  };
}

/** Technical score in [-1, 1] from daily bars: the mean of the votes. */
export function technicalScore(bars: DailyCandle[]): number | null {
  const votes = technicalVotes(bars);
  if (!votes) return null;
  const values = Object.values(votes);
  return values.reduce((t, v) => t + v, 0) / values.length;
}

/** Sentiment score in [-1, 1] with a 24h half-life; coverage = classified articles in the window. */
export function sentimentScore(entries: SentimentEntry[], now: Date): { score: number; coverage: number } {
  const window = entries.filter((e) => now.getTime() - e.classifiedAt.getTime() <= 3 * 24 * 3600_000);
  if (!window.length) return { score: 0, coverage: 0 };
  let weight = 0;
  let total = 0;
  for (const e of window) {
    const ageH = (now.getTime() - e.classifiedAt.getTime()) / 3600_000;
    const w = e.confidence * Math.pow(0.5, ageH / 24);
    const value = e.direction === "bullish" ? 1 : e.direction === "bearish" ? -1 : 0;
    total += value * w;
    weight += w;
  }
  return { score: weight > 0 ? clamp1(total / weight) : 0, coverage: window.length };
}

export function stanceWord(combined: number): StanceWord {
  if (combined >= 0.25) return "bullish";
  if (combined <= -0.25) return "bearish";
  return "range";
}

const STANCE_ZH: Record<StanceWord, string> = { bullish: "偏多", bearish: "偏空", range: "震荡" };

export function buildStance(
  symbol: string,
  day: string,
  bars: DailyCandle[],
  levels: LevelSet,
  entries: SentimentEntry[],
  now = new Date(),
): StanceResult | null {
  const technical = technicalScore(bars);
  if (technical === null) return null;
  const { score: sentiment, coverage } = sentimentScore(entries, now);
  // Sentiment joins only when enough articles were classified; otherwise it cannot outvote the tape.
  const sentimentWeight = coverage >= 5 ? 0.35 : 0.15;
  const combined = technical * (1 - sentimentWeight) + sentiment * sentimentWeight;
  const stance = stanceWord(combined);

  const reasons: string[] = [];
  const closes = bars.map((b) => b.close);
  const price = closes.at(-1)!;
  const ma20 = sma(closes, 20);
  if (ma20 !== null) reasons.push(price >= ma20 ? `价格在 20 日均线上方` : `价格在 20 日均线下方`);
  const rsi14 = rsi(closes);
  if (rsi14 !== null) reasons.push(`RSI ${rsi14.toFixed(0)}`);
  if (levels.resistance.length) reasons.push(`上方阻力 ${levels.resistance.at(-1)!.price.toFixed(2)}（${levels.resistance.at(-1)!.kind}）`);
  if (levels.support.length) reasons.push(`下方支撑 ${levels.support[0]!.price.toFixed(2)}（${levels.support[0]!.kind}）`);
  if (coverage >= 3) reasons.push(`近 3 天 ${coverage} 条入选新闻情绪均值 ${sentiment >= 0 ? "+" : ""}${sentiment.toFixed(2)}`);
  else reasons.push(`新闻情绪样本不足（${coverage} 条），以技术面为主`);
  return { symbol, day, stance, technical: Number(technical.toFixed(3)), sentiment: Number(sentiment.toFixed(3)), reasons, coverage };
}

export const stanceZh = (s: StanceWord) => STANCE_ZH[s];
