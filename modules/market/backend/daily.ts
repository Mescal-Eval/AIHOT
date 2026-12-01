// The 07:00 job: refresh daily bars, snapshot the day's indicators and key levels (the rules
// compare against yesterday's snapshot), and store yesterday's stance for the report and the API.
import { beijingDate } from "@aihot/contracts/time";
import { sql } from "@aihot/backend/db";
import { dailyCandles, refreshDaily } from "./candles.ts";
import { keyLevels } from "./levels.ts";
import { recentSentiment } from "./sentiment.ts";
import { buildStance, type StanceResult } from "./stance.ts";
import { SYMBOLS } from "./symbols.ts";
import { bollinger, macd, realizedVol, rsi, sma } from "./indicators.ts";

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

export async function runDaily(now = new Date()): Promise<{ symbols: string[]; stance: StanceResult | null }> {
  await refreshDaily();
  const day = beijingDate(now);
  const symbols: string[] = [];
  let stance: StanceResult | null = null;
  for (const def of SYMBOLS) {
    if (!def.eastSecid) continue;
    const bars = await dailyCandles(def.key);
    const levels = keyLevels(def.key, day, bars, def.roundStep);
    if (!levels) continue;
    const closes = bars.map((b) => b.close);
    const macdV = macd(closes);
    const metrics: Metrics = {
      ma5: sma(closes, 5), ma20: sma(closes, 20), ma60: sma(closes, 60),
      rsi: rsi(closes), histogram: macdV?.histogram ?? null,
      realizedVol: realizedVol(closes),
      atr: null, bollUpper: bollinger(closes)?.upper ?? null, bollLower: bollinger(closes)?.lower ?? null,
    };
    await sql`
      INSERT INTO market_indicators (symbol, day, metrics, levels)
      VALUES (${def.key}, ${day}, ${sql.json(metrics as never)}, ${sql.json(levels as never)})
      ON CONFLICT (symbol, day) DO UPDATE SET metrics = EXCLUDED.metrics, levels = EXCLUDED.levels, created_at = now()`;
    symbols.push(def.key);
  }
  // Yesterday's stance for XAU, stored once the daily bars are in.
  const bars = await dailyCandles("XAUUSD");
  const levels = keyLevels("XAUUSD", day, bars, SYMBOLS.find((s) => s.key === "XAUUSD")?.roundStep ?? null);
  const sentiment = await recentSentiment(72);
  if (levels) {
    stance = buildStance("XAUUSD", day, bars, levels, sentiment, now);
    if (stance) {
      await sql`
        INSERT INTO market_stance (symbol, day, stance, technical, sentiment, reasons)
        VALUES (${stance.symbol}, ${stance.day}, ${stance.stance}, ${stance.technical}, ${stance.sentiment}, ${sql.json(stance.reasons as never)})
        ON CONFLICT (symbol, day) DO UPDATE SET stance = EXCLUDED.stance, technical = EXCLUDED.technical,
          sentiment = EXCLUDED.sentiment, reasons = EXCLUDED.reasons, created_at = now()`;
    }
  }
  return { symbols, stance };
}
