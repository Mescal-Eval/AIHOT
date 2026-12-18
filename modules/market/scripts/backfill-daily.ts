// One-off: stores a symbol's whole daily history, paging the K-line source from today backwards.
// The nightly refresh keeps the latest 520 daily bars current; the signal table's daily record
// wants the decades behind them. Run inside the worker container:
//   node modules/market/scripts/backfill-daily.ts XAUUSD
import { closeDb, sql } from "@aihot/backend/db";
import { addDays, beijingDate } from "@aihot/contracts/time";
import { dailyBarClosed, storeCandleRows } from "../backend/candles.ts";
import { fetchEastCandles } from "../backend/providers/eastmoney.ts";
import { CANDLE_SYMBOLS } from "../backend/symbols.ts";

const PAGE = 1000;
/** The source closes some connections of its own accord (2026-12-08: one answer in seven for an afternoon); the next try is a new draw. */
const TRIES = 6;
const MOST_PAGES = 40;

async function page(symbol: string, end: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchEastCandles(symbol, "1d", PAGE, end);
    } catch (error) {
      if (attempt >= TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
}

const symbol = process.argv[2] ?? "";
if (!CANDLE_SYMBOLS.includes(symbol)) {
  console.error(`usage: node modules/market/scripts/backfill-daily.ts <${CANDLE_SYMBOLS.join("|")}>`);
  process.exit(2);
}
// The daily rules read a bar as closed only once it has been written since its session ended: a
// bar still forming is left to the nightly job, which stores it once it is final. A fetched row is
// written at the moment it is read.
const now = new Date();
// The source's pages include the day they stop at, so the next page stops the day before this one began.
let stop = "";
let written = 0;
for (let pages = 1; pages <= MOST_PAGES; pages++) {
  const fetched = await page(symbol, stop ? addDays(stop, -1).replaceAll("-", "") : "20500101");
  if (!fetched.length) break;
  const candles = fetched.filter((c) => dailyBarClosed(c.ts, now, now));
  if (candles.length) {
    written += await storeCandleRows(candles.map((c) => ({
      symbol: c.symbol, bar: c.bar, ts: c.ts, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, source_name: c.sourceName,
    })));
  }
  const begins = beijingDate(fetched[0]!.ts);
  if (fetched.length < PAGE || begins === stop) break;
  stop = begins;
}
const [span] = await sql<{ bars: number; first: Date; last: Date }[]>`
  SELECT count(*)::int AS bars, min(ts) AS first, max(ts) AS last FROM market_candles WHERE symbol = ${symbol} AND bar = '1d'`;
console.log(`${symbol}: wrote ${written} rows; ${span!.bars} daily bars stored, ${beijingDate(span!.first)} .. ${beijingDate(span!.last)}`);
await closeDb();
