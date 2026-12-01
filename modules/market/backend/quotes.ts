// Poll job: fetch one routed quote set and upsert it into market_quotes. The public API and the
// pages read only this table — nothing fetches upstream from a request handler.
import { sql } from "@aihot/backend/db";
import { fetchQuotes, type RoutedQuote } from "./providers/router.ts";
import { SYMBOLS } from "./symbols.ts";

export interface PollResult {
  symbols: number;
  fetched: number;
  stored: number;
}

/** One poll cycle: every followed symbol, best source per symbol. */
export async function pollQuotes(now = new Date()): Promise<PollResult> {
  const routed = await fetchQuotes(now);
  const stored = await storeQuotes(routed, now);
  return { symbols: SYMBOLS.length, fetched: routed.length, stored };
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
    if (rows.count) stored++;
  }
  return stored;
}

/** How long ago the freshest quote in the table was fetched (null: nothing yet). */
export async function quotesAgeMs(now = new Date()): Promise<number | null> {
  const [row] = await sql<{ age_ms: number | null }[]>`
    SELECT EXTRACT(EPOCH FROM (${now} - max(fetched_at))) * 1000 AS age_ms FROM market_quotes`;
  return row?.age_ms ?? null;
}
