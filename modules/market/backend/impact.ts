// What gold did after a selected report: the price moves 15 minutes, 1 hour and 4 hours after
// publication, read from the stored 1-minute bars. The reader sees whether the market agreed with
// the classifier's direction; nothing here calls a model. Runs in the worker every few minutes
// until a report's last horizon is reached.
import { sql } from "@aihot/backend/db";

/** Minutes after publication of each move; the last one is when a report is done. */
export const IMPACT_HORIZONS = [15, 60, 240] as const;

export interface ImpactMove {
  minutes: number;
  /** Change from the base price in percent; null until the horizon is reached. */
  percent: number | null;
}

export interface Impact {
  /** London gold's last close at or before publication (the first one after it over a closed market). */
  base: { price: number; at: string };
  moves: ImpactMove[];
}

/** A 1-hour move smaller than this (percent) is the market not reacting, whichever way it points. */
export const IMPACT_MIN = 0.2;

export type ImpactVerdict = "aligned" | "diverged" | "flat" | "pending" | "none";

/**
 * The moves at each horizon from one series of 1-minute closes. Horizons count from publication, or
 * from the first bar after it when the market was closed. A horizon not reached yet (or with no bar
 * stored by then) stays null, so the job comes back to it.
 */
export function priceImpact(publishedAt: Date, bars: Array<{ ts: Date; close: number }>, now = new Date()): Impact | null {
  const base = bars.filter((b) => b.ts <= publishedAt).at(-1) ?? bars[0];
  if (!base) return null;
  const origin = base.ts > publishedAt ? base.ts.getTime() : publishedAt.getTime();
  const moves = IMPACT_HORIZONS.map((minutes) => {
    const due = origin + minutes * 60_000;
    if (due > now.getTime()) return { minutes, percent: null };
    const at = bars.filter((b) => b.ts.getTime() <= due).at(-1);
    return { minutes, percent: at ? ((at.close / base.close) - 1) * 100 : null };
  });
  return { base: { price: base.close, at: base.ts.toISOString() }, moves };
}

/** Whether the hour after publication agreed with the classified direction. */
export function impactVerdict(direction: "bullish" | "bearish" | "neutral", impact: Impact | null): ImpactVerdict {
  if (!impact) return "pending";
  if (direction === "neutral") return "none";
  const hour = impact.moves.find((m) => m.minutes === 60)?.percent;
  if (hour === null || hour === undefined) return "pending";
  if (Math.abs(hour) < IMPACT_MIN) return "flat";
  return (hour > 0) === (direction === "bullish") ? "aligned" : "diverged";
}

/** Measures and stores one report's impact; null when no 1-minute bar covers its publication. */
export async function computeImpact(articleId: string, publishedAt: Date, now = new Date()): Promise<Impact | null> {
  const bars = await sql<{ ts: Date; close: number }[]>`
    SELECT ts, close FROM market_candles
    WHERE symbol = 'XAUUSD' AND bar = '1m'
      AND ts >= ${new Date(publishedAt.getTime() - 5 * 60_000)}
      AND ts <= ${new Date(publishedAt.getTime() + (IMPACT_HORIZONS.at(-1)! + 5) * 60_000)}
    ORDER BY ts`;
  const impact = priceImpact(publishedAt, bars, now);
  if (impact) {
    await sql`UPDATE market_sentiment SET impact = ${sql.json(impact as never)} WHERE article_id = ${articleId}`;
  }
  return impact;
}

/**
 * The impact task: selected, classified reports of the last days whose last horizon is not stored
 * yet, oldest first. Returns how many were measured.
 */
export async function runImpact(now = new Date(), limit = 50): Promise<number> {
  const rows = await sql<{ article_id: string; published_at: Date }[]>`
    SELECT p.article_id, p.published_at
    FROM publications p JOIN market_sentiment m ON m.article_id = p.article_id
    WHERE p.selected AND p.visibility = 'public' AND p.published_at IS NOT NULL
      AND p.published_at > now() - interval '6 days'
      AND (m.impact IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(m.impact->'moves', '[]'::jsonb)) e WHERE e->>'percent' IS NULL))
    ORDER BY p.published_at LIMIT ${limit}`;
  let done = 0;
  for (const row of rows) {
    if (await computeImpact(row.article_id, row.published_at, now)) done++;
  }
  return done;
}
