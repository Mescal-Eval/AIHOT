// The day's stance: one direction word with reasons, from a technical score (indicators) and a
// news sentiment score (selected articles the model classified). Numbers come from code; the
// sentiment side is only allowed in when enough articles were classified.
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

/** Technical score in [-1, 1] from daily bars and key levels. */
export function technicalScore(bars: DailyCandle[], levels: LevelSet): number | null {
  const closes = bars.map((b) => b.close);
  if (closes.length < 60) return null;
  const price = closes.at(-1)!;
  const votes: number[] = [];
  const ma20 = sma(closes, 20);
  if (ma20 !== null) votes.push(clamp1((price - ma20) / ma20 * 40));
  const ma5 = sma(closes, 5);
  const ma20b = sma(closes, 20);
  if (ma5 !== null && ma20b !== null) votes.push(clamp1((ma5 - ma20b) / ma20b * 40));
  const rsi14 = rsi(closes);
  if (rsi14 !== null) votes.push(clamp1((rsi14 - 50) / 25));
  const macdV = macd(closes);
  if (macdV) votes.push(clamp1(macdV.histogram / (price * 0.004)));
  const mom = momentum(closes, 5);
  if (mom !== null) votes.push(clamp1(mom / 2));
  if (levels.support.length && levels.resistance.length) {
    const low = levels.support[0]!.price;
    const high = levels.resistance.at(-1)!.price;
    if (high > low) votes.push(clamp1(((price - low) / (high - low)) * 2 - 1));
  }
  const boll = bollinger(closes);
  if (boll && boll.upper > boll.lower) votes.push(clamp1(((price - boll.middle) / ((boll.upper - boll.lower) / 2)) * 0.5));
  if (!votes.length) return null;
  return clamp1(votes.reduce((t, v) => t + v, 0) / votes.length);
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
  const technical = technicalScore(bars, levels);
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
