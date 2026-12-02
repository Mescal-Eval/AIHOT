// K-line maintenance: fill 1m/5m gaps on their short schedule, keep daily history deep enough for
// the indicators (≈2 years of 1d bars), and store only what Eastmoney answered (single source).
import { sql } from "@aihot/backend/db";
import { fetchEastCandles } from "./providers/eastmoney.ts";
import { CANDLE_SYMBOLS, type CandleBar } from "./symbols.ts";

export const DAILY_HISTORY_BARS = 520;
const INTRADAY_BATCH = 240;

async function upsertCandles(candles: Awaited<ReturnType<typeof fetchEastCandles>>): Promise<number> {
  if (!candles.length) return 0;
  // Object rows: the driver reads the keys as column names (events/hot.ts saveHeat).
  const rows = candles.map((c) => ({
    symbol: c.symbol, bar: c.bar, ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close,
    volume: c.volume, source_name: c.sourceName,
  }));
  const stored = await sql`
    INSERT INTO market_candles ${sql(rows)}
    ON CONFLICT (symbol, bar, ts) DO UPDATE SET
      open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close,
      volume = EXCLUDED.volume, source_name = EXCLUDED.source_name
    RETURNING 1`;
  return stored.count;
}

export interface CandleResult {
  symbol: string;
  bar: CandleBar;
  fetched: number;
  stored: number;
}

/** One symbol, one bar kind: fetch the latest `limit` rows and upsert them. */
export async function refreshCandles(symbol: string, bar: CandleBar, limit: number): Promise<CandleResult> {
  const fetched = await fetchEastCandles(symbol, bar, limit);
  const stored = await upsertCandles(fetched);
  return { symbol, bar, fetched: fetched.length, stored };
}

/** The intraday task (every few minutes): top up 1m and 5m bars for every candle-bearing symbol. */
export async function refreshIntraday(): Promise<CandleResult[]> {
  const out: CandleResult[] = [];
  for (const bar of ["1m", "5m"] as const) {
    for (const symbol of CANDLE_SYMBOLS) {
      out.push(await refreshCandles(symbol, bar, INTRADAY_BATCH));
    }
  }
  return out;
}

/** Daily bars, for the 07:00 job and the first run after an empty database. */
export async function refreshDaily(): Promise<CandleResult[]> {
  const out: CandleResult[] = [];
  for (const symbol of CANDLE_SYMBOLS) out.push(await refreshCandles(symbol, "1d", DAILY_HISTORY_BARS));
  return out;
}

/** Daily closes, oldest first; the indicator and level functions take this shape. */
export interface DailyCandle {
  ts: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export async function dailyCandles(symbol: string, limit = DAILY_HISTORY_BARS): Promise<DailyCandle[]> {
  const rows = await sql<{ ts: Date; open: number; high: number; low: number; close: number; volume: number | null }[]>`
    SELECT ts, open, high, low, close, volume FROM market_candles
    WHERE symbol = ${symbol} AND bar = '1d' ORDER BY ts DESC LIMIT ${limit}`;
  return rows.reverse().map((r) => ({ ts: r.ts, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume }));
}

/** Intraday bars with their full OHLCV, oldest first, for the panel's chart. */
export async function intradayCandles(symbol: string, bar: "1m" | "5m", limit: number): Promise<Array<{ ts: Date; open: number; high: number; low: number; close: number; volume: number | null }>> {
  const rows = await sql<{ ts: Date; open: number; high: number; low: number; close: number; volume: number | null }[]>`
    SELECT ts, open, high, low, close, volume FROM market_candles
    WHERE symbol = ${symbol} AND bar = ${bar} ORDER BY ts DESC LIMIT ${limit}`;
  return rows.reverse();
}

/** The latest stored daily bar's day (YYYY-MM-DD, Beijing) per symbol; empty when none. */
export async function latestDailyDays(): Promise<Record<string, string>> {
  const rows = await sql<{ symbol: string; day: string }[]>`
    SELECT symbol, to_char(ts AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day FROM market_candles
    WHERE bar = '1d' AND ts IN (SELECT max(ts) FROM market_candles WHERE bar = '1d' GROUP BY symbol)`;
  return Object.fromEntries(rows.map((r) => [r.symbol, r.day]));
}
