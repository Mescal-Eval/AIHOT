// A long history of COMEX gold futures, imported once from Yahoo Finance's chart endpoint. The free
// K-line source's intraday history reaches back days and was cut shorter without notice (2026-12-17:
// six weeks of hourly bars became five within an hour), too little to say what six hours or a day
// usually move, or how a signal on the hourly chart has fared. Futures and spot move together; the
// rows are kept apart from the site's own candles, and whatever is read off them names the series.
// Nothing here calls out: the chart answer is handed to the import as a file.
import { sql } from "@aihot/backend/db";
import { closedBuckets, type Bar } from "./candles.ts";

export const RESEARCH_SOURCE = "yahoo";
export const RESEARCH_SYMBOL = "GC";
/** The one frame stored; longer frames are rolled up from it on read. */
export const RESEARCH_BAR = "60m";
export const RESEARCH_LABEL = "COMEX 期金（Yahoo Finance）";

const BAR_MS = 60 * 60_000;
/** Rows per INSERT: the driver sends a row's columns as parameters, and one statement takes at most 65535. */
const IMPORT_BATCH = 2000;

type Row = Pick<Bar, "ts" | "open" | "high" | "low" | "close" | "volume">;

/**
 * The bars of one chart answer, stamped where each closed (Yahoo stamps the start). Only bars the
 * clock says have closed come back: while the market is open the answer ends with the bar still
 * forming and, after it, the latest quote on a stamp of its own minute. A bar without a price is
 * skipped too: the answer carries nulls for the hours that did not trade.
 */
export function yahooBars(answer: unknown, now: Date = new Date()): Row[] {
  const chart = (answer as { chart?: { result?: Array<{ timestamp?: unknown; indicators?: { quote?: unknown } }> } })?.chart?.result?.[0];
  const stamps = Array.isArray(chart?.timestamp) ? chart.timestamp : [];
  const quote = (Array.isArray(chart?.indicators?.quote) ? chart.indicators.quote[0] : undefined) as Record<string, unknown> | undefined;
  if (!stamps.length || !quote) return [];
  const series = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const open = series(quote.open);
  const high = series(quote.high);
  const low = series(quote.low);
  const close = series(quote.close);
  const volume = series(quote.volume);
  const price = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const out: Row[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const start = stamps[i];
    // Stamped on the hour, and closed by now.
    if (typeof start !== "number" || (start * 1000) % BAR_MS !== 0 || start * 1000 + BAR_MS > now.getTime()) continue;
    if (![open[i], high[i], low[i], close[i]].every(price)) continue;
    const traded = volume[i];
    out.push({
      ts: new Date(start * 1000 + BAR_MS),
      open: open[i] as number, high: high[i] as number, low: low[i] as number, close: close[i] as number,
      volume: price(traded) ? traded : null,
    });
  }
  return out;
}

/** Stores research bars under their key, a row read again replacing the one stored; returns how many rows were written. */
export async function importResearchBars(bars: Row[]): Promise<number> {
  let written = 0;
  for (let at = 0; at < bars.length; at += IMPORT_BATCH) {
    const rows = bars.slice(at, at + IMPORT_BATCH).map((b) => ({ source: RESEARCH_SOURCE, symbol: RESEARCH_SYMBOL, frame: RESEARCH_BAR, ...b }));
    written += (await sql`
      INSERT INTO market_research_bars ${sql(rows)}
      ON CONFLICT (source, symbol, frame, ts) DO UPDATE SET
        open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close, volume = EXCLUDED.volume
      RETURNING 1`).count;
  }
  return written;
}

/** The stored research bars of one frame, oldest first and stamped where each closed; `until` leaves out what the site's own record already holds. */
export async function researchBars(frame: "60m" | "4h", since: Date, until: Date | null = null): Promise<Bar[]> {
  const rows = await sql<Row[]>`
    SELECT ts, open, high, low, close, volume FROM market_research_bars
    WHERE source = ${RESEARCH_SOURCE} AND symbol = ${RESEARCH_SYMBOL} AND frame = ${RESEARCH_BAR} AND ts > ${since}
      AND (${until ?? null}::timestamptz IS NULL OR ts <= ${until ?? null})
    ORDER BY ts`;
  // The series ends where the import ended, so its last bucket may be short: it is left out.
  return frame === "60m" ? rows : closedBuckets(rows, 240, false);
}
