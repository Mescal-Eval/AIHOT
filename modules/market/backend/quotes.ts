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
export const POLLED = SYMBOLS.filter((s) => !isEquity(s)).map((s) => s.key);

/**
 * A round the sources left short is not passed off as complete (a refused request is dropped by the
 * fetcher): what arrived is already stored, and the run goes on record naming what did not.
 */
export function completeQuotes(wanted: ReadonlyArray<string>, got: ReadonlyArray<{ symbol: string }>): void {
  const has = new Set(got.map((q) => q.symbol));
  const missing = wanted.filter((key) => !has.has(key)).map((key) => symbolDef(key)?.name ?? key);
  if (missing.length) throw new Error(missingMessage(missing));
}

/** A poll's failure names what it did not bring back; missingQuotes reads the names back off this. */
const missingMessage = (names: readonly string[]) => `报价有 ${names.length} 个品种没取到：${names.join("、")}`;
const missingOf = (error: string): string[] => /报价有 \d+ 个品种没取到：(.+)/.exec(error)?.[1]?.split("、") ?? [];

/** How far back the poll's failed rounds are counted, and how many must name a symbol before it counts as missing. */
export const MISSING_WINDOW_MINUTES = 15;
const MISSING_ROUNDS = 10;

/**
 * The symbols the minute poll has kept going without, by name and by how many failed rounds. The
 * quote table's own fetch time cannot tell: a source answering with an older stamp than the stored
 * one leaves the row untouched while it answers every minute. The poll's record can — each failed
 * round names what did not come back.
 */
export async function missingQuotes(now = new Date()): Promise<Array<{ name: string; rounds: number }>> {
  const rows = await sql<{ error: string | null }[]>`
    SELECT error FROM job_runs
    WHERE job = 'market.poll' AND status = 'failed' AND started_at <= ${now} AND started_at > ${new Date(now.getTime() - MISSING_WINDOW_MINUTES * 60_000)}`;
  const rounds = new Map<string, number>();
  for (const { error } of rows) for (const name of missingOf(error ?? "")) rounds.set(name, (rounds.get(name) ?? 0) + 1);
  return [...rounds].filter(([, n]) => n >= MISSING_ROUNDS).map(([name, rounds]) => ({ name, rounds }));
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
