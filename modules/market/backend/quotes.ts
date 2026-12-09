// Poll jobs: fetch one routed quote set and upsert it into market_quotes. The public API and the
// pages read only this table — nothing fetches upstream from a request handler. London spot's price
// is also kept minute by minute in market_ticks: the tape reading (tape.ts) measures the last half
// hour off it, so it does not wait on the K-line refresh.
import { sql } from "@aihot/backend/db";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { fetchEquityQuotes, fetchQuotes, type RoutedQuote } from "./providers/router.ts";
import { EQUITY_SYMBOLS, SYMBOLS, TAPE_SYMBOL, isEquity, symbolDef } from "./symbols.ts";

export interface PollResult {
  symbols: number;
  fetched: number;
  stored: number;
}

type QuoteFetcher = (now: Date) => Promise<RoutedQuote[]>;

/** What the minute poll must bring back: every followed symbol that is not on the slower equities poll. */
const POLLED = SYMBOLS.filter((s) => !isEquity(s)).map((s) => s.key);

/**
 * A round the sources left short is not passed off as complete (a refused request is dropped by the
 * fetcher): what arrived is already stored, and the run goes on record naming what did not.
 */
export function completeQuotes(wanted: ReadonlyArray<string>, got: ReadonlyArray<{ symbol: string }>): void {
  const has = new Set(got.map((q) => q.symbol));
  const missing = wanted.filter((key) => !has.has(key)).map((key) => symbolDef(key)?.name ?? key);
  if (missing.length) throw new Error(`报价有 ${missing.length} 个品种没取到：${missing.join("、")}`);
}

/** One poll cycle: every followed symbol of the fast group, best source per symbol. */
export async function pollQuotes(now = new Date(), fetcher: QuoteFetcher = fetchQuotes): Promise<PollResult> {
  const routed = await fetcher(now);
  const stored = await storeQuotes(routed, now);
  completeQuotes(POLLED, routed);
  return { symbols: POLLED.length, fetched: routed.length, stored };
}

/**
 * The equities' own poll (every few minutes). The A-share and Hong Kong boards trade 09:30–16:00
 * Beijing with a lunch break, so outside that window nothing moves and nothing is asked of the source.
 */
export function asiaEquitiesOpen(now = new Date()): boolean {
  const date = beijingDate(now.toISOString());
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const clock = beijingTime(now);
  return weekday !== 0 && weekday !== 6 && clock >= "09:15" && clock <= "16:10";
}

export async function pollEquities(now = new Date(), fetcher: QuoteFetcher = fetchEquityQuotes): Promise<PollResult> {
  if (!asiaEquitiesOpen(now)) return { symbols: EQUITY_SYMBOLS.length, fetched: 0, stored: 0 };
  const routed = await fetcher(now);
  const stored = await storeQuotes(routed, now);
  completeQuotes(EQUITY_SYMBOLS, routed);
  return { symbols: EQUITY_SYMBOLS.length, fetched: routed.length, stored };
}

/** Upserts a routed quote set; an older quote never overwrites a newer one. Testable against the DB. */
export async function storeQuotes(routed: RoutedQuote[], now = new Date()): Promise<number> {
  let stored = 0;
  for (const q of routed) {
    const changePercent = q.previousClose ? ((q.price - q.previousClose) / q.previousClose) * 100 : null;
    const rows = await sql`
      INSERT INTO market_quotes (symbol, price, open, high, low, previous_close, change_percent, quote_at, source_name, delayed, fetched_at)
      VALUES (${q.symbol}, ${q.price}, ${q.open}, ${q.high}, ${q.low}, ${q.previousClose}, ${changePercent}, ${q.quoteAt}, ${q.sourceName}, ${q.delayed}, ${now})
      ON CONFLICT (symbol) DO UPDATE SET
        price = EXCLUDED.price, open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
        previous_close = EXCLUDED.previous_close, change_percent = EXCLUDED.change_percent,
        quote_at = EXCLUDED.quote_at, source_name = EXCLUDED.source_name, delayed = EXCLUDED.delayed, fetched_at = EXCLUDED.fetched_at
      WHERE market_quotes.quote_at <= EXCLUDED.quote_at`;
    if (rows.count) {
      stored++;
      // A quote that moved the panel forward is a new price of the tape; a repeated one is not stored twice.
      if (q.symbol === TAPE_SYMBOL) {
        await sql`INSERT INTO market_ticks (symbol, ts, price) VALUES (${q.symbol}, ${q.quoteAt}, ${q.price}) ON CONFLICT DO NOTHING`;
      }
    }
  }
  return stored;
}

/** How long ago the freshest quote in the table was fetched (null: nothing yet). */
export async function quotesAgeMs(now = new Date()): Promise<number | null> {
  const [row] = await sql<{ age_ms: number | null }[]>`
    SELECT EXTRACT(EPOCH FROM (${now} - max(fetched_at))) * 1000 AS age_ms FROM market_quotes`;
  return row?.age_ms ?? null;
}
