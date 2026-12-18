// The 07:00 job: refresh daily bars, snapshot the day's indicators and key levels (the rules
// compare against yesterday's snapshot), snapshot the gold ETFs' shares outstanding, store
// yesterday's stance for the report and the API, and recompute what the classic signals have been
// worth. The catch-up job replaces the snapshots that had
// to be taken without their day's bars once the source answers for them, and takes the day's
// shares snapshot when the morning's fetch was refused.
import { beijingDate } from "@aihot/contracts/time";
import { sql } from "@aihot/backend/db";
import { complete, dailyCandles, refreshDaily } from "./candles.ts";
import { keyLevels } from "./levels.ts";
import { ETF_SERIES, snapshotEtfShares, snapshotEtfSharesFor } from "./macro.ts";
import { recentSentiment } from "./sentiment.ts";
import { refreshSetupStats } from "./setups.ts";
import { buildStance, type StanceResult } from "./stance.ts";
import { CANDLE_SYMBOLS, ETF_SYMBOLS, symbolDef } from "./symbols.ts";
import { atr, bollinger, macd, realizedVol, rsi, sma } from "./indicators.ts";

/** The indicator values one snapshot stores (the rules diff against these). */
export interface Metrics {
  ma5: number | null;
  ma20: number | null;
  ma60: number | null;
  rsi: number | null;
  histogram: number | null;
  realizedVol: number | null;
  atr: number | null;
  bollUpper: number | null;
  bollLower: number | null;
}

export interface DailyResult {
  /** The symbols whose indicators and key levels the day's snapshot holds. */
  symbols: string[];
  /** Snapshotted without their day's daily bars, which the source refused; the catch-up job replaces them. */
  owed: string[];
  stance: StanceResult | null;
  etfShares: string[];
  /** The funds whose shares fetch the source refused; the catch-up job retries the day's missing rows. */
  sharesOwed: string[];
}

export async function runDaily(now = new Date(), fetcher?: Parameters<typeof refreshDaily>[1], sharesFetcher?: Parameters<typeof snapshotEtfShares>[1]): Promise<DailyResult> {
  const day = beijingDate(now);
  const round = await refreshDaily(undefined, fetcher);
  const owed = new Set(round.missed.map((m) => m.symbol));
  const symbols: string[] = [];
  for (const key of CANDLE_SYMBOLS) {
    if (await snapshotIndicators(key, day, owed.has(key))) symbols.push(key);
  }
  // The gold ETFs' shares, before the boards open: the last session's creations and redemptions. A
  // refused fetch is recorded and retried by the catch-up job; it must not fail the day.
  const shares = await snapshotEtfShares(now, sharesFetcher);
  // Yesterday's stance for XAU, stored once the daily bars are in.
  const bars = await dailyCandles("XAUUSD", undefined, now);
  const levels = keyLevels("XAUUSD", day, bars, symbolDef("XAUUSD")?.roundStep ?? null);
  const sentiment = await recentSentiment(72);
  let stance: StanceResult | null = null;
  if (levels) {
    stance = buildStance("XAUUSD", day, bars, levels, sentiment, now);
    if (stance) await storeStance(stance);
  }
  // What each classic signal has been worth, off the day's bars: the signal table's record.
  await refreshSetupStats(now);
  return { symbols, owed: [...owed], stance, etfShares: shares.done, sharesOwed: shares.missed };
}

/**
 * The day's indicators and key levels of one symbol, off whatever daily bars are stored. One taken
 * without the day's bars is marked: its pivots are a day old until the catch-up job replaces it.
 */
export async function snapshotIndicators(symbol: string, day: string, stale: boolean): Promise<boolean> {
  const def = symbolDef(symbol);
  if (!def) return false;
  const bars = await dailyCandles(symbol);
  const levels = keyLevels(symbol, day, bars, def.roundStep);
  if (!levels) return false;
  const closes = bars.map((b) => b.close);
  const metrics: Metrics = {
    ma5: sma(closes, 5), ma20: sma(closes, 20), ma60: sma(closes, 60),
    rsi: rsi(closes), histogram: macd(closes)?.histogram ?? null,
    realizedVol: realizedVol(closes),
    atr: atr(bars), bollUpper: bollinger(closes)?.upper ?? null, bollLower: bollinger(closes)?.lower ?? null,
  };
  await sql`
    INSERT INTO market_indicators (symbol, day, metrics, levels, daily_stale)
    VALUES (${symbol}, ${day}, ${sql.json(metrics as never)}, ${sql.json(levels as never)}, ${stale})
    ON CONFLICT (symbol, day) DO UPDATE SET metrics = EXCLUDED.metrics, levels = EXCLUDED.levels,
      daily_stale = EXCLUDED.daily_stale, created_at = now()`;
  return true;
}

/**
 * Replaces today's snapshots that were taken without their daily bars, as soon as the source answers
 * for them, and takes the day's missing shares rows (the daily job itself runs every day, weekends
 * included, so the catch-up retries on one too). While some are still owed the run counts as failed,
 * naming them.
 */
export async function catchUpDaily(now = new Date(), fetcher?: Parameters<typeof refreshDaily>[1], sharesFetcher?: Parameters<typeof snapshotEtfShares>[1]): Promise<{ caughtUp: string[]; sharesCaughtUp: string[] }> {
  const day = beijingDate(now);
  const sharesCaughtUp: string[] = [];
  for (const def of ETF_SYMBOLS) {
    const [row] = await sql`SELECT 1 FROM market_macro WHERE series = ${ETF_SERIES(def.key)} AND day = ${day}`;
    if (row) continue;
    try {
      if (await snapshotEtfSharesFor(def.key, day, sharesFetcher)) sharesCaughtUp.push(def.key);
    } catch { /* the source still refuses; the next round tries again */ }
  }
  const owed = await sql<{ symbol: string }[]>`SELECT symbol FROM market_indicators WHERE day = ${day} AND daily_stale ORDER BY symbol`;
  if (!owed.length) return { caughtUp: [], sharesCaughtUp };
  const symbols = owed.map((r) => r.symbol);
  const round = await refreshDaily(symbols, fetcher);
  const caughtUp: string[] = [];
  for (const symbol of symbols) {
    if (round.missed.some((m) => m.symbol === symbol)) continue;
    if (await snapshotIndicators(symbol, day, false)) caughtUp.push(symbol);
  }
  complete(round);
  return { caughtUp, sharesCaughtUp };
}

/** The stance reading of its Beijing day; a later reading of the same day replaces the earlier one. */
export async function storeStance(stance: StanceResult): Promise<void> {
  await sql`
    INSERT INTO market_stance (symbol, day, stance, technical, sentiment, reasons)
    VALUES (${stance.symbol}, ${stance.day}, ${stance.stance}, ${stance.technical}, ${stance.sentiment}, ${sql.json(stance.reasons as never)})
    ON CONFLICT (symbol, day) DO UPDATE SET stance = EXCLUDED.stance, technical = EXCLUDED.technical,
      sentiment = EXCLUDED.sentiment, reasons = EXCLUDED.reasons, created_at = now()`;
}
