// A self-built 5-minute series for the tape symbol, aggregated from the site's own minute quotes
// (market_ticks). The free K-line source only reaches about a week back, so a downtime gap would be
// lost for good; these bars are the research record that keeps accumulating. No volume: spot gold
// has none. Rebuilt every minute for the current bucket and the one before it, so a quote that lands
// just after the last rebuild is not missed.
import { sql } from "@aihot/backend/db";
import { TAPE_SYMBOL } from "./symbols.ts";

const BAR_MINUTES = 5;

/** Rebuilds the 5-minute bars covering `now`'s bucket and the one before it, from the stored minute quotes. */
export async function buildBars5m(now = new Date()): Promise<void> {
  const bucketMs = BAR_MINUTES * 60_000;
  const first = Math.floor((now.getTime() - bucketMs) / bucketMs) * bucketMs;
  for (let start = first; start <= now.getTime(); start += bucketMs) {
    const ticks = await sql<{ price: string }[]>`
      SELECT price FROM market_ticks WHERE symbol = ${TAPE_SYMBOL} AND ts >= ${new Date(start)} AND ts < ${new Date(start + bucketMs)} ORDER BY ts`;
    if (!ticks.length) continue;
    const prices = ticks.map((t) => Number(t.price));
    await sql`
      INSERT INTO market_bar5m (symbol, ts, open, high, low, close, ticks)
      VALUES (${TAPE_SYMBOL}, ${new Date(start)}, ${prices[0]}, ${Math.max(...prices)}, ${Math.min(...prices)}, ${prices[prices.length - 1]}, ${prices.length})
      ON CONFLICT (symbol, ts) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
        close = EXCLUDED.close, ticks = EXCLUDED.ticks`;
  }
}
