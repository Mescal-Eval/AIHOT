// K-line maintenance: fill 1m/5m gaps on their short schedule, roll the 5m rows up into hourly
// bars, keep daily history deep enough for the indicators (≈2 years of 1d bars), and store only
// what Eastmoney answered (single source). Intraday rows are stamped with the minute the bar
// closed: the 10:35 row covers 10:30–10:35.
import { sql } from "@aihot/backend/db";
import { addDays, beijingAt, beijingDate, beijingMidnight, BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { fetchEastCandles } from "./providers/eastmoney.ts";
import type { Frame } from "./frames.ts";
import { CANDLE_SYMBOLS, type CandleBar } from "./symbols.ts";

export const DAILY_HISTORY_BARS = 520;
const INTRADAY_BATCH = 240;
/** The hourly bars are rolled up from a day of 5-minute rows each round, so a row that lands late is still met. */
const HOURLY_REBUILD_MS = 86_400_000;

type CandleRow = { symbol: string; bar: string; ts: Date; open: number; high: number; low: number; close: number; volume: number | null; source_name: string };

/** Stores candles under their key, stamped with when they were written; a row read again replaces the one stored. */
export async function storeCandleRows(candles: CandleRow[], now: Date = new Date()): Promise<number> {
  if (!candles.length) return 0;
  // Object rows: the driver reads the keys as column names (events/hot.ts saveHeat).
  const rows = candles.map((c) => ({ ...c, written_at: now }));
  const stored = await sql`
    INSERT INTO market_candles ${sql(rows)}
    ON CONFLICT (symbol, bar, ts) DO UPDATE SET
      open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close,
      volume = EXCLUDED.volume, source_name = EXCLUDED.source_name, written_at = EXCLUDED.written_at
    RETURNING 1`;
  return stored.count;
}

async function upsertCandles(candles: Awaited<ReturnType<typeof fetchEastCandles>>): Promise<number> {
  return storeCandleRows(candles.map((c) => ({
    symbol: c.symbol, bar: c.bar, ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close,
    volume: c.volume, source_name: c.sourceName,
  })));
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

/** The intraday task (every few minutes): top up 1m and 5m bars for every candle-bearing symbol, then roll up the hourly bars. */
export async function refreshIntraday(fetcher?: CandleFetcher): Promise<CandleResult[]> {
  const round = await refreshRound(INTRADAY_TASKS, fetcher);
  // The roll-up reads what is stored, so it runs whether or not the source answered in full.
  await buildBars60m();
  return complete(round);
}

/** Daily bars, for the 07:00 job: deep enough for the indicators. A round that got some symbols still returns those and names the others. */
export async function refreshDaily(symbols: readonly string[] = CANDLE_SYMBOLS, fetcher?: CandleFetcher): Promise<CandleRound> {
  return refreshRound(symbols.map((symbol) => ({ symbol, bar: "1d" as const, limit: DAILY_HISTORY_BARS })), fetcher);
}

/** A stored row with the name of the source that answered it. */
interface SourcedBar extends Bar {
  source_name: string;
}

/**
 * Rolls the stored 5-minute bars up into hourly ones, for every candle-bearing symbol. The hourly
 * bars are not fetched: the source cut its hourly history from six weeks to five days within an
 * hour (2026-12-17) and answers nothing to a page asked for older rows, too little to say what six
 * hours or a day usually move. Rolled up here the series keeps whatever the 5-minute rows held, for
 * good. A bucket is written once the source has moved past its end, so no hourly row is half-built.
 */
export async function buildBars60m(): Promise<number> {
  let stored = 0;
  for (const symbol of CANDLE_SYMBOLS) {
    const [newest] = await sql<{ ts: Date | null }[]>`SELECT max(ts) AS ts FROM market_candles WHERE symbol = ${symbol} AND bar = '60m'`;
    const since = newest?.ts ? new Date(newest.ts.getTime() - HOURLY_REBUILD_MS) : new Date(0);
    const rows = await sql<SourcedBar[]>`
      SELECT ts, open, high, low, close, volume, source_name FROM market_candles
      WHERE symbol = ${symbol} AND bar = '5m' AND ts > ${since} ORDER BY ts`;
    const buckets = closedBuckets(rows, 60, false);
    stored += await storeCandleRows(buckets.map((b) => ({
      symbol, bar: "60m", ts: b.ts, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, source_name: rows[0]!.source_name,
    })));
  }
  return stored;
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

/**
 * Daily closes, oldest first. Only bars that have closed come back: the source lists the new day's
 * row from the morning on, and the 07:00 job stores it as it stands then, so the newest row can be
 * a session still running.
 */
export async function dailyCandles(symbol: string, limit = DAILY_HISTORY_BARS, now: Date = new Date()): Promise<DailyCandle[]> {
  const rows = await sql<WrittenBar[]>`
    SELECT ts, open, high, low, close, volume, written_at FROM market_candles
    WHERE symbol = ${symbol} AND bar = '1d' ORDER BY ts DESC LIMIT ${limit}`;
  const closed = rows.filter((r) => dailyBarClosed(r.ts, r.written_at, now));
  return closed.reverse().map((r) => ({ ts: r.ts, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume }));
}

/** Intraday bars with their full OHLCV, oldest first, for the panel's chart. */
export async function intradayCandles(symbol: string, bar: "1m" | "5m" | "60m", limit: number): Promise<Array<{ ts: Date; open: number; high: number; low: number; close: number; volume: number | null }>> {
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
// The chart offers more granularities than the stored bars: 15m from the stored 5m rows, 4h from
// the stored hourly rows, weekly from the permanent daily rows. Aggregation happens at read time in
// the module's read layer — request handlers never touch the upstream APIs.

export const API_INTERVALS = ["1m", "5m", "15m", "60m", "4h", "1d", "1w"] as const;
export type ApiInterval = (typeof API_INTERVALS)[number];

type StoredBar = "1m" | "5m" | "60m" | "1d";

/** Minutes in each stored bar; daily bars are stamped per Beijing day instead. */
const BAR_MINUTES: Record<StoredBar, number | null> = { "1m": 1, "5m": 5, "60m": 60, "1d": null };

/** Which stored bar an API interval reads, how many source rows make one output bar. */
const INTERVAL_SOURCE: Record<ApiInterval, { bar: StoredBar; minutes: number | null; per: number }> = {
  "1m": { bar: "1m", minutes: 1, per: 1 },
  "5m": { bar: "5m", minutes: 5, per: 1 },
  "15m": { bar: "5m", minutes: 15, per: 3 },
  "60m": { bar: "60m", minutes: 60, per: 1 },
  "4h": { bar: "60m", minutes: 240, per: 4 },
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

/** One stored or aggregated bar. Rows read off the table are stamped as the source stamped them: an intraday bar by the minute it closed, a daily bar by its Beijing midnight. */
export interface Bar {
  ts: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

/** A row as stored: a bar, and when it was last written (nothing for rows written before that was recorded). */
export interface WrittenBar extends Bar {
  written_at: Date | null;
}

/**
 * Merges ordered intraday rows into N-minute buckets. A row is stamped with the minute its bar
 * closed, so it belongs to the bucket holding that minute: the 10:30 row (10:25–10:30) closes the
 * 10:15 bucket instead of opening the 10:30 one. The output bar is keyed by its bucket's start
 * (epoch math; the 8h offset is divisible).
 */
export function bucketByMinutes<B extends Bar>(rows: readonly B[], minutes: number): ChartCandle[] {
  const spanMs = minutes * 60_000;
  const out: ChartCandle[] = [];
  for (const r of rows) {
    const key = Math.floor((r.ts.getTime() - 1) / spanMs) * spanMs;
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
export function weeklyFromDaily(rows: Bar[]): ChartCandle[] {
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

/**
 * The chart's read face: any offered interval, oldest first, at most `limit` output bars. The daily
 * bars are the closed sessions, as the rules read them: the row the morning job stores at the open
 * is a session still running.
 */
export async function intervalCandles(symbol: string, interval: ApiInterval, limit: number, now: Date = new Date()): Promise<ChartCandle[]> {
  const { bar, minutes, per } = INTERVAL_SOURCE[interval];
  const rows = await sql<WrittenBar[]>`
    SELECT ts, open, high, low, close, volume, written_at FROM market_candles
    WHERE symbol = ${symbol} AND bar = ${bar} ORDER BY ts DESC LIMIT ${Math.min(Math.max(limit * per, per), 4000)}`;
  const ordered = bar === "1d" ? rows.reverse().filter((r) => dailyBarClosed(r.ts, r.written_at, now)) : rows.reverse();
  if (interval === "1w") return weeklyFromDaily(ordered).slice(-limit);
  // A bar read at its own granularity goes out as stored, stamped as the source stamped it.
  if (minutes === null || (per === 1 && minutes === BAR_MINUTES[bar])) return ordered.slice(-limit);
  return bucketByMinutes(ordered, minutes).slice(-limit);
}

// ── Time frames ───────────────────────────────────────────────────────────────────────────────

/**
 * Buckets of an intraday series that have closed, each stamped where it closed. A fetched series'
 * newest row is the bar the source is still building, so the bucket holding it is left out. The
 * rolled-up hourly rows are all final, and their last bucket stays once a row closed at its end.
 */
export function closedBuckets<B extends Bar>(rows: readonly B[], minutes: number, rowsAreFinal: boolean): Bar[] {
  const spanMs = minutes * 60_000;
  const buckets = bucketByMinutes(rows, minutes);
  const last = buckets.at(-1);
  const newest = rows.at(-1);
  // A final newest row closes its bucket only when its stamp is that bucket's end.
  if (last && newest && (!rowsAreFinal || newest.ts.getTime() < last.ts.getTime() + spanMs)) buckets.pop();
  return buckets.map((b) => ({ ts: new Date(b.ts.getTime() + spanMs), open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
}

/**
 * Whether the daily bar stored at `ts` (Beijing midnight of its date) has closed by `now`. The
 * 24-hour session of date D runs to 06:15 the next morning, and the nightly job stores the bar at
 * 07:00, so a bar is read as closed from 07:00 on the day after its date — and only once its row has
 * been written since then. The source lists the new day's row from the morning on and the 07:00 job
 * stores it as it stands then: a row nobody has rewritten by the next morning, the source having
 * refused the night's job, may still be that first snapshot. A row written before `written_at` was
 * recorded (null) is read by the clock alone.
 */
export function dailyBarClosed(ts: Date, writtenAt: Date | null, now: Date): boolean {
  const settled = beijingAt(addDays(beijingDate(ts), 1), "07:00").getTime();
  return now.getTime() >= settled && (writtenAt === null || writtenAt.getTime() >= settled);
}

/** The stored daily bars that have closed, each stamped where it closed (the next Beijing midnight). */
function closedDaily(rows: WrittenBar[], now: Date): Bar[] {
  return rows.filter((r) => dailyBarClosed(r.ts, r.written_at, now)).map((r) => ({ ...r, ts: beijingMidnight(addDays(beijingDate(r.ts), 1)) }));
}

async function barsSince(symbol: string, bar: StoredBar, since: Date): Promise<WrittenBar[]> {
  return sql<WrittenBar[]>`
    SELECT ts, open, high, low, close, volume, written_at FROM market_candles
    WHERE symbol = ${symbol} AND bar = ${bar} AND ts > ${since} ORDER BY ts`;
}

/** The closed bars of one frame out of the rows it is stored as, oldest first, stamped where each closed. */
function frameOf(rows: WrittenBar[], frame: Frame, now: Date): Bar[] {
  if (frame === "15m") return closedBuckets(rows, 15, false);
  if (frame === "4h") return closedBuckets(rows, 240, true);
  if (frame === "1d") return closedDaily(rows, now);
  return frame === "60m" ? rows : rows.slice(0, -1);
}

/** Where a frame's bars come from: the stored kind, and how many of its rows make one bar of the frame. */
const FRAME_SOURCE: Record<Frame, { bar: StoredBar; per: number }> = {
  "5m": { bar: "5m", per: 1 }, "15m": { bar: "5m", per: 3 }, "60m": { bar: "60m", per: 1 }, "4h": { bar: "60m", per: 4 }, "1d": { bar: "1d", per: 1 },
};

/**
 * The closed bars of one time frame of a symbol since a moment, oldest first: what that frame's
 * tape reading and its signals are read on. `since` bounds how far back is read.
 */
export async function frameBars(symbol: string, frame: Frame, since: Date, now: Date = new Date()): Promise<Bar[]> {
  return frameOf(await barsSince(symbol, FRAME_SOURCE[frame].bar, since), frame, now);
}

/**
 * The newest `count` closed bars of one time frame, oldest first. Read by count, not over a stretch
 * of clock time: the clock has nights, weekends and outages in it, and a stretch that holds two
 * hundred five-minute bars on a Tuesday holds a dozen on Monday morning.
 */
export async function lastFrameBars(symbol: string, frame: Frame, count: number, now: Date = new Date()): Promise<Bar[]> {
  // Two bars of rows to spare: the newest is left out while it forms, and the oldest bucket may begin mid-bar.
  const { bar, per } = FRAME_SOURCE[frame];
  const rows = await sql<WrittenBar[]>`
    SELECT ts, open, high, low, close, volume, written_at FROM market_candles
    WHERE symbol = ${symbol} AND bar = ${bar} ORDER BY ts DESC LIMIT ${(count + 2) * per + 1}`;
  return frameOf(rows.reverse(), frame, now).slice(-count);
}
