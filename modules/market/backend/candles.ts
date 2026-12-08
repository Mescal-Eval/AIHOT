// K-line maintenance: fill 1m/5m gaps on their short schedule, keep daily history deep enough for
// the indicators (≈2 years of 1d bars), and store only what Eastmoney answered (single source).
import { sql } from "@aihot/backend/db";
import { addDays, beijingDate, beijingMidnight, BEIJING_TIMEZONE } from "@aihot/contracts/time";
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

export interface CandleRound {
  stored: CandleResult[];
  /** What the source still refused after its tries. The rest of the round ran regardless. */
  missed: Array<{ symbol: string; bar: CandleBar; error: string }>;
}

type CandleFetcher = typeof fetchEastCandles;

const CANDLE_TRIES = 3;
const CANDLE_RETRY_MS = 1_000;

/** The same request again after a refusal: Eastmoney serves part of what it is asked while closing the
 * rest (2026-12-08: one answer in seven for an afternoon), and the next try is a new draw. */
async function asked(fetcher: CandleFetcher, symbol: string, bar: CandleBar, limit: number): Promise<Awaited<ReturnType<CandleFetcher>>> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetcher(symbol, bar, limit);
    } catch (error) {
      if (attempt >= CANDLE_TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, CANDLE_RETRY_MS));
    }
  }
}

/** One symbol, one bar kind: fetch the latest `limit` rows and upsert them. */
export async function refreshCandles(symbol: string, bar: CandleBar, limit: number, fetcher: CandleFetcher = fetchEastCandles): Promise<CandleResult> {
  const fetched = await asked(fetcher, symbol, bar, limit);
  const stored = await upsertCandles(fetched);
  return { symbol, bar, fetched: fetched.length, stored };
}

/** Every request of the round is made, whatever the earlier ones did; one the source refuses is listed, not thrown. */
export async function refreshRound(
  tasks: ReadonlyArray<{ symbol: string; bar: CandleBar; limit: number }>,
  fetcher: CandleFetcher = fetchEastCandles,
): Promise<CandleRound> {
  const round: CandleRound = { stored: [], missed: [] };
  for (const task of tasks) {
    try {
      round.stored.push(await refreshCandles(task.symbol, task.bar, task.limit, fetcher));
    } catch (error) {
      round.missed.push({ symbol: task.symbol, bar: task.bar, error: String(error instanceof Error ? error.message : error).slice(0, 160) });
    }
  }
  return round;
}

/** The round's stored results, or what is missing, so that the run is recorded as failed with the cause. */
export function complete(round: CandleRound): CandleResult[] {
  if (!round.missed.length) return round.stored;
  const names = round.missed.map((m) => `${m.symbol}/${m.bar}`).join("、");
  throw new Error(`K 线有 ${round.missed.length} 项没取到：${names}（${round.missed[0]!.error}）`);
}

const INTRADAY_TASKS = (["1m", "5m"] as const).flatMap((bar) => CANDLE_SYMBOLS.map((symbol) => ({ symbol, bar, limit: INTRADAY_BATCH })));

/** The intraday task (every few minutes): top up 1m and 5m bars for every candle-bearing symbol. */
export async function refreshIntraday(fetcher?: CandleFetcher): Promise<CandleResult[]> {
  return complete(await refreshRound(INTRADAY_TASKS, fetcher));
}

/** Daily bars, for the 07:00 job: deep enough for the indicators. A round that got some symbols still returns those and names the others. */
export async function refreshDaily(symbols: readonly string[] = CANDLE_SYMBOLS, fetcher?: CandleFetcher): Promise<CandleRound> {
  return refreshRound(symbols.map((symbol) => ({ symbol, bar: "1d" as const, limit: DAILY_HISTORY_BARS })), fetcher);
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
    SELECT symbol, to_char(ts AT TIME ZONE ${BEIJING_TIMEZONE}, 'YYYY-MM-DD') AS day FROM market_candles
    WHERE bar = '1d' AND ts IN (SELECT max(ts) FROM market_candles WHERE bar = '1d' GROUP BY symbol)`;
  return Object.fromEntries(rows.map((r) => [r.symbol, r.day]));
}

// ── Chart intervals ─────────────────────────────────────────────────────────────────────
// The chart offers more granularities than the three stored bars: 15m/60m are aggregated from the
// stored 5m rows, weekly from the permanent daily rows. Aggregation happens at read time in the
// module's read layer — request handlers never touch the upstream APIs.

export const API_INTERVALS = ["1m", "5m", "15m", "60m", "1d", "1w"] as const;
export type ApiInterval = (typeof API_INTERVALS)[number];

/** Which stored bar an API interval reads, how many source rows make one output bar. */
const INTERVAL_SOURCE: Record<ApiInterval, { bar: "1m" | "5m" | "1d"; minutes: number | null; per: number }> = {
  "1m": { bar: "1m", minutes: 1, per: 1 },
  "5m": { bar: "5m", minutes: 5, per: 1 },
  "15m": { bar: "5m", minutes: 15, per: 3 },
  "60m": { bar: "5m", minutes: 60, per: 12 },
  "1d": { bar: "1d", minutes: null, per: 1 },
  "1w": { bar: "1d", minutes: null, per: 5 },
};

export interface ChartCandle {
  ts: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

type RawRow = { ts: Date; open: number; high: number; low: number; close: number; volume: number | null };

/** Merges ordered rows into N-minute buckets (bucket key = bucket start, epoch math; 8h offset is divisible). */
export function bucketByMinutes(rows: RawRow[], minutes: number): ChartCandle[] {
  const spanMs = minutes * 60_000;
  const out: ChartCandle[] = [];
  for (const r of rows) {
    const key = Math.floor(r.ts.getTime() / spanMs) * spanMs;
    const last = out.at(-1);
    if (last && last.ts.getTime() === key) {
      last.high = Math.max(last.high, r.high);
      last.low = Math.min(last.low, r.low);
      last.close = r.close;
      if (r.volume !== null) last.volume = (last.volume ?? 0) + r.volume;
    } else {
      out.push({ ts: new Date(key), open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume });
    }
  }
  return out;
}

/** Merges ordered daily rows into Beijing calendar weeks (Monday starts), bucket key = Monday 00:00 Beijing. */
export function weeklyFromDaily(rows: RawRow[]): ChartCandle[] {
  const out: ChartCandle[] = [];
  for (const r of rows) {
    const day = beijingDate(r.ts);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 Sunday
    const mondayOffset = (weekday + 6) % 7; // days since Monday
    const monday = beijingMidnight(addDays(day, -mondayOffset));
    const last = out.at(-1);
    if (last && last.ts.getTime() === monday.getTime()) {
      last.high = Math.max(last.high, r.high);
      last.low = Math.min(last.low, r.low);
      last.close = r.close;
      if (r.volume !== null) last.volume = (last.volume ?? 0) + r.volume;
    } else {
      out.push({ ts: monday, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume });
    }
  }
  return out;
}

/** The chart's read face: any offered interval, oldest first, at most `limit` output bars. */
export async function intervalCandles(symbol: string, interval: ApiInterval, limit: number): Promise<ChartCandle[]> {
  const { bar, minutes, per } = INTERVAL_SOURCE[interval];
  const rows = await sql<RawRow[]>`
    SELECT ts, open, high, low, close, volume FROM market_candles
    WHERE symbol = ${symbol} AND bar = ${bar} ORDER BY ts DESC LIMIT ${Math.min(Math.max(limit * per, per), 4000)}`;
  const ordered = rows.reverse();
  if (interval === "1w") return weeklyFromDaily(ordered).slice(-limit);
  if (minutes === null) return ordered.slice(-limit);
  return bucketByMinutes(ordered, minutes).slice(-limit);
}
